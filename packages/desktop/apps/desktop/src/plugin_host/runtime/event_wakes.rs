//! Dormancy state machine, workspace-scoped badge tracking, and server-event wake routing for
//! dormant bundled `goal` (asleep on sessions confirmed to have no `/goal`, bounded by count,
//! bytes, and TTL) and `usage` (asleep while the Model Picker is closed), waking on matching SSE
//! events so live `/goal` pills and `hittab#66845` low-credit / Go usage indicators stay current.
//! The same entries tell the composer's button how the open session's goal stands
//! ([`goal_standing`]), with no VM asked.

#[cfg(feature = "perf-monitor")]
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use hittab_plugin_runtime::dormant::GoalStanding;

use crate::App;
use crate::plugin_host::server_id_str;

/// Maximum `(server_id, session_id)` pairs whose goal's standing is remembered.
const MAX_GOAL_EMPTY_ENTRIES: usize = 64;
/// Maximum heap bytes retained by those entries.
const MAX_GOAL_EMPTY_BYTES: usize = 16 * 1024;
/// Minimum capacity retained after shrink hysteresis.
const GOAL_EMPTY_MIN_CAP: usize = 16;
/// TTL (seconds) of a no-goal entry, so a transient failed RPC cannot hide a goal indefinitely.
const GOAL_EMPTY_TTL_SECS: f64 = 600.0;

#[derive(Clone, Debug, PartialEq)]
pub(super) struct GoalEntry {
    server_id: String,
    session_id: String,
    standing: GoalStanding,
    confirmed_at: f64,
}

impl GoalEntry {
    fn heap_bytes(&self) -> usize {
        std::mem::size_of::<Self>()
            .saturating_add(self.server_id.capacity())
            .saturating_add(self.session_id.capacity())
    }

    fn fresh_at(&self, now: f64) -> bool {
        now >= self.confirmed_at && now - self.confirmed_at < GOAL_EMPTY_TTL_SECS
    }
}

#[derive(Debug)]
struct PendingGoalSettlement {
    server_id: String,
    session_id: String,
    epoch: u64,
    standing: GoalStanding,
}

/// Thread-safe, untracked completion queue delivering background `hittab.goal/get` outcomes
/// into `GoalDormancy` during `poll_plugins` or `goal_needs_wake` with zero redraw-forcing jobs.
#[derive(Default)]
pub(crate) struct GoalSettlementQueue {
    has_pending: AtomicBool,
    pending: Mutex<Vec<PendingGoalSettlement>>,
}

impl GoalSettlementQueue {
    pub(crate) fn push(&self, server_id: String, session_id: String, epoch: u64, standing: GoalStanding) {
        if let Ok(mut queue) = self.pending.lock() {
            if queue.len() >= MAX_GOAL_EMPTY_ENTRIES {
                queue.remove(0);
            }
            queue.push(PendingGoalSettlement { server_id, session_id, epoch, standing });
            self.has_pending.store(true, Ordering::Release);
        }
    }

    fn drain(&self) -> Vec<PendingGoalSettlement> {
        if !self.has_pending.load(Ordering::Acquire) {
            return Vec::new();
        }
        let Ok(mut queue) = self.pending.lock() else {
            return Vec::new();
        };
        self.has_pending.store(false, Ordering::Release);
        std::mem::take(&mut *queue)
    }

    fn clear(&self) {
        if !self.has_pending.load(Ordering::Acquire) {
            return;
        }
        if let Ok(mut queue) = self.pending.lock() {
            self.has_pending.store(false, Ordering::Release);
            queue.clear();
        }
    }

    #[cfg(feature = "perf-monitor")]
    fn estimated_bytes(&self) -> usize {
        if !self.has_pending.load(Ordering::Relaxed) {
            return 0;
        }
        let Ok(queue) = self.pending.try_lock() else {
            return 0;
        };
        queue.iter().fold(
            queue.capacity().saturating_mul(std::mem::size_of::<PendingGoalSettlement>()),
            |acc, item| {
                acc.saturating_add(item.server_id.capacity())
                    .saturating_add(item.session_id.capacity())
            },
        )
    }
}

#[derive(Default)]
enum GoalDormancyState {
    #[default]
    Empty,
    Tracking {
        entries: Vec<GoalEntry>,
        bytes: usize,
    },
}

/// How each `(server_id, session_id)`'s goal stands, and the background settlement queue. A
/// confirmed no-goal session keeps the dormant `goal` window VM asleep.
#[derive(Default)]
pub(super) struct GoalDormancy {
    state: GoalDormancyState,
    queue: Arc<GoalSettlementQueue>,
}

pub(super) enum GoalEvent<'a> {
    Note { server_id: &'a str, session_id: &'a str, standing: GoalStanding, now: f64 },
    InvalidateSession { server_id: &'a str, session_id: &'a str },
    InvalidateServer { server_id: &'a str },
    Clear,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum GoalEffect {
    None,
    Changed,
}

impl GoalDormancyState {
    fn entry(&self, server_id: &str, session_id: &str) -> Option<&GoalEntry> {
        match self {
            Self::Empty => None,
            Self::Tracking { entries, .. } => {
                entries.iter().find(|e| e.server_id == server_id && e.session_id == session_id)
            }
        }
    }

    fn is_confirmed_empty(&self, server_id: &str, session_id: &str, now: f64) -> bool {
        self.entry(server_id, session_id).is_some_and(|e| e.standing == GoalStanding::None && e.fresh_at(now))
    }

    fn step(&mut self, event: GoalEvent<'_>) -> GoalEffect {
        match event {
            GoalEvent::Clear => match std::mem::take(self) {
                Self::Empty => GoalEffect::None,
                Self::Tracking { .. } => GoalEffect::Changed,
            },
            GoalEvent::InvalidateSession { server_id, session_id } => {
                self.retain_entries(|e| !(e.server_id == server_id && e.session_id == session_id))
            }
            GoalEvent::InvalidateServer { server_id } => {
                self.retain_entries(|e| e.server_id != server_id)
            }
            GoalEvent::Note { server_id, session_id, standing, now } => {
                let mut entries = match std::mem::replace(self, Self::Empty) {
                    Self::Empty => Vec::new(),
                    Self::Tracking { entries, .. } => entries,
                };
                entries.retain(|e| {
                    (e.standing != GoalStanding::None || e.fresh_at(now))
                        && !(e.server_id == server_id && e.session_id == session_id)
                });
                let mut bytes: usize = entries.iter().map(GoalEntry::heap_bytes).sum();
                let entry = GoalEntry {
                    server_id: server_id.to_owned(),
                    session_id: session_id.to_owned(),
                    standing,
                    confirmed_at: now,
                };
                let entry_bytes = entry.heap_bytes();
                while entries.len() >= MAX_GOAL_EMPTY_ENTRIES
                    || (!entries.is_empty() && bytes.saturating_add(entry_bytes) > MAX_GOAL_EMPTY_BYTES)
                {
                    let evicted = entries.remove(0);
                    bytes = bytes.saturating_sub(evicted.heap_bytes());
                }
                if entry_bytes <= MAX_GOAL_EMPTY_BYTES {
                    bytes = bytes.saturating_add(entry_bytes);
                    entries.push(entry);
                }
                *self = if entries.is_empty() {
                    Self::Empty
                } else {
                    Self::Tracking { entries, bytes }
                };
                GoalEffect::Changed
            }
        }
    }

    fn retain_entries(&mut self, keep: impl Fn(&GoalEntry) -> bool) -> GoalEffect {
        let Self::Tracking { entries, bytes } = self else {
            return GoalEffect::None;
        };
        let before = entries.len();
        entries.retain(keep);
        if entries.len() == before {
            return GoalEffect::None;
        }
        if entries.is_empty() {
            *self = Self::Empty;
            return GoalEffect::Changed;
        }
        *bytes = entries.iter().map(GoalEntry::heap_bytes).sum();
        if entries.capacity() > MAX_GOAL_EMPTY_ENTRIES
            && entries.len().saturating_mul(4) <= entries.capacity()
        {
            entries.shrink_to(entries.len().max(GOAL_EMPTY_MIN_CAP));
        }
        GoalEffect::Changed
    }

    #[cfg(feature = "perf-monitor")]
    fn estimated_bytes(&self) -> usize {
        match self {
            Self::Empty => 0,
            Self::Tracking { entries, bytes } => {
                let spare = entries.capacity().saturating_sub(entries.len());
                bytes.saturating_add(spare.saturating_mul(std::mem::size_of::<GoalEntry>()))
            }
        }
    }
}

impl GoalDormancy {
    pub(super) fn is_confirmed_empty(&self, server_id: &str, session_id: &str, now: f64) -> bool {
        self.state.is_confirmed_empty(server_id, session_id, now)
    }

    pub(super) fn step(&mut self, event: GoalEvent<'_>) -> GoalEffect {
        if matches!(event, GoalEvent::Clear) {
            self.queue.clear();
        }
        self.state.step(event)
    }

    #[cfg(feature = "perf-monitor")]
    pub(super) fn estimated_bytes(&self) -> usize {
        self.state
            .estimated_bytes()
            .saturating_add(self.queue.estimated_bytes())
    }
}

/// Invalidation epoch of `GoalDormancy` (bumped on `rpc.hittab.goal.changed`, reconnects, server
/// switches, non-null goals, and resets) so stale `hittab.goal/get` replies never win.
pub(crate) fn goal_epoch(app: &App) -> u64 {
    rune::Tracked::untracked(&app.plugins).dormant.active.goal_epoch.get()
}

pub(crate) fn bump_goal_epoch(app: &App) {
    bump_goal_epoch_host(rune::Tracked::untracked(&app.plugins).as_ref());
}

fn bump_goal_epoch_host(plugins: &crate::plugin_host::PluginHost) {
    let cell = &plugins.dormant.active.goal_epoch;
    cell.set(cell.get().wrapping_add(1));
}

/// Steps the `GoalDormancy` machine (its `GoalEffect` is informational).
fn goal_step(plugins: &crate::plugin_host::PluginHost, event: GoalEvent<'_>) {
    plugins.dormant.active.goal_empty.borrow_mut().step(event);
}

/// A live window whose server link is up (not `reconnect::down`).
fn connected(app: &App) -> bool {
    app.live() && !crate::reconnect::down(app)
}

fn active_server_id(app: &App) -> &str {
    server_id_str(crate::servers::runtime::active(app))
}

fn is_desired_server(app: &App, srv: &str) -> bool {
    server_id_str(&crate::servers::runtime::desired(app)) == srv
}

fn push_unique(ids: &mut Vec<String>, id: &str) {
    if !ids.iter().any(|p| p == id) {
        ids.push(id.to_owned());
    }
}

/// Clones this window's thread-safe background `hittab.goal/get` settlement queue.
pub(crate) fn goal_settlement_queue(app: &App) -> Arc<GoalSettlementQueue> {
    Arc::clone(&rune::Tracked::untracked(&app.plugins).dormant.active.goal_empty.borrow().queue)
}

/// Drains any background `hittab.goal/get` outcomes into `GoalDormancy` without touching
/// tracked cells or forcing a redraw.
pub(crate) fn drain_goal_settlements(app: &App) {
    let queue = {
        let plugins = rune::Tracked::untracked(&app.plugins);
        let empty = plugins.dormant.active.goal_empty.borrow();
        if !empty.queue.has_pending.load(Ordering::Acquire) {
            return;
        }
        Arc::clone(&empty.queue)
    };
    for item in queue.drain() {
        note_goal_settled(app, &item.server_id, &item.session_id, item.epoch, item.standing);
    }
}

/// How `session`'s goal stands on the active server. Reads nothing tracked: the goal's bar
/// redraws the composer with every change.
pub(crate) fn goal_standing(app: &App, session: &str) -> GoalStanding {
    drain_goal_settlements(app);
    let goals = rune::Tracked::untracked(&app.plugins).dormant.active.goal_empty.borrow();
    goals.state.entry(active_server_id(app), session).map_or(GoalStanding::None, |e| e.standing)
}

/// Whether dormant bundled plugin `id`'s composer pill can render anything for `session` right
/// now, matching `goal`'s dormancy contract so sessions without a goal never wake idle plugin VMs.
pub(crate) fn composer_pill_needs_wake(app: &App, id: &str, session: &str, include_goal: bool) -> bool {
    match id {
        "goal" => include_goal && goal_needs_wake(app, session),
        _ => true,
    }
}

pub(crate) fn goal_needs_wake(app: &App, session: &str) -> bool {
    drain_goal_settlements(app);
    if !connected(app) {
        return false;
    }
    let active = crate::servers::runtime::active(app);
    if crate::session::meta::open::is_side_effects_armed(app, active, session) {
        return false;
    }
    let srv = server_id_str(active);
    let empty = rune::Tracked::untracked(&app.plugins).dormant.active.goal_empty.borrow();
    !empty.is_confirmed_empty(srv, session, *app.clock)
}

/// Records a settled `hittab.goal/get` RPC outcome at once (no 45 s active-sleep sweep wait),
/// keeping the `reconnect::down` gate, active-server scope, TTL, caps, and epoch guard.
fn note_goal_settled(
    app: &App,
    server_id: &str,
    session_id: &str,
    epoch: u64,
    standing: GoalStanding,
) {
    let plugins = rune::Tracked::untracked(&app.plugins);
    let goals = &plugins.dormant.active;
    // An answer from before some change still counts for a session nothing was heard of since.
    let heard = goals.goal_empty.borrow().state.entry(server_id, session_id).is_some();
    if goals.goal_epoch.get() != epoch && (heard || standing == GoalStanding::None) {
        return;
    }
    if standing != GoalStanding::None {
        bump_goal_epoch_host(plugins);
    } else if !connected(app) || active_server_id(app) != server_id {
        return;
    }
    goal_step(plugins, GoalEvent::Note { server_id, session_id, standing, now: *app.clock });
}

pub(super) fn collect_file_viewers(app: &App, file_instances: &[&str], plugins: &mut Vec<String>) {
    if file_instances.is_empty() {
        return;
    }
    let host = rune::Tracked::untracked(&app.plugins);
    for (id, a) in &host.dormant.asleep {
        if super::first_screen::needs_file_viewer(&a.record, file_instances) {
            push_unique(plugins, id);
        }
    }
    if !file_instances.iter().any(|inst| inst.starts_with("//") && inst.len() > 2) {
        return;
    }
    for f in host.boot.later() {
        let id = &f.manifest.id;
        if !super::sources::contributions(id).contains(&"FileViewer") || plugins.contains(id) {
            continue;
        }
        let matches = super::sources::files_hash(id, &f.origin, f.tier)
            .and_then(|h| host.dormant.kept(id, &h))
            .is_none_or(|rec| super::first_screen::needs_file_viewer(rec, file_instances));
        if matches {
            plugins.push(id.clone());
        }
    }
}

/// Wakes dormant or deferred plugins owning stored tabs (plus matching file viewers
/// for `file` tabs) in `session`'s side/split or (`bottom`) bottom pane before it opens.
pub(crate) fn wake_for_pane(app: &mut App, session: &str, bottom: bool) {
    let side_state = app.kernel.slots.untracked(&crate::panels::SIDE);
    let Some(side) = side_state.sessions.get(app.panel_root(session)) else {
        return;
    };
    let tabs = &side.tab_state.tabs;
    let mut plugins: Vec<String> = Vec::new();
    let mut file_instances: Vec<String> = Vec::new();
    for k in &tabs.all {
        let is_bottom =
            tabs.panes.get(k).copied().unwrap_or(crate::panels::SessionPane::Side) == crate::panels::SessionPane::Bottom;
        if is_bottom != bottom {
            continue;
        }
        if let Some((owner, inst)) = crate::panels::tabs::split_panel_key(k) {
            push_unique(&mut plugins, owner);
            if owner == "file" {
                file_instances.push(inst.to_owned());
            }
        }
    }
    if !file_instances.is_empty() {
        let refs: Vec<&str> = file_instances.iter().map(String::as_str).collect();
        collect_file_viewers(app, &refs, &mut plugins);
    }
    for id in plugins {
        let _ = super::boot::ensure_plugin_running(app, &id);
    }
}

/// Untracked: whether a dormant plugin owns a visible side/split/bottom pane tab on the active
/// session (safety net for pane opens outside `features/panels`, e.g. `restore_rest`).
pub(super) fn has_shown_dormant_pane(app: &App) -> bool {
    if super::engine::is_failed(app) { return false; }
    let asleep = &rune::Tracked::untracked(&app.plugins).dormant.asleep;
    if asleep.is_empty() || app.narrow() || app.settings_open() {
        return false;
    }
    let crate::Route::Session { id: session, .. } = rune::Tracked::untracked(&app.route) else {
        return false;
    };
    let side_state = app.kernel.slots.untracked(&crate::panels::SIDE);
    let Some(side) = side_state.sessions.get(app.panel_root(session)) else {
        return false;
    };
    let side_open = if rune::Tracked::untracked(&app.settings).shared_side_panel {
        side_state.shared_open.unwrap_or(false)
    } else {
        side.visibility.open()
    };
    if !side_open && !side.bottom_open {
        return false;
    }
    let tabs = &side.tab_state.tabs;
    for k in &tabs.all {
        let visible = match tabs.panes.get(k).copied().unwrap_or(crate::panels::SessionPane::Side) {
            crate::panels::SessionPane::Bottom => side.bottom_open,
            _ => side_open,
        };
        if !visible {
            continue;
        }
        if let Some((owner, inst)) = crate::panels::tabs::split_panel_key(k) {
            if asleep.contains_key(owner) {
                return true;
            }
            if owner == "file"
                && asleep
                    .values()
                    .any(|a| super::first_screen::needs_file_viewer(&a.record, &[inst]))
            {
                return true;
            }
        }
    }
    false
}

/// Wakes any dormant plugin owning a currently visible side/split/bottom pane tab on the active
/// session (including matching `file_viewers` when a `file` tab is visible).
pub(super) fn wake_shown_pane_plugins(app: &mut App) -> bool {
    if !has_shown_dormant_pane(app) {
        return false;
    }
    let crate::Route::Session { id: session, .. } = rune::Tracked::untracked(&app.route) else {
        return false;
    };
    let session = session.clone();
    let shown = super::first_screen::shown_panel_tabs(app, &session);
    let asleep = &rune::Tracked::untracked(&app.plugins).dormant.asleep;
    let mut ids: Vec<String> = Vec::new();
    let mut file_instances: Vec<&str> = Vec::new();
    for (owner, inst) in shown {
        if asleep.contains_key(owner) {
            push_unique(&mut ids, owner);
        }
        if owner == "file" {
            file_instances.push(inst);
        }
    }
    if !file_instances.is_empty() {
        for (id, a) in asleep {
            if super::first_screen::needs_file_viewer(&a.record, &file_instances) {
                push_unique(&mut ids, id);
            }
        }
    }
    let wake = |app: &mut App, id: &str| super::dormant::wake(app, id, super::dormant::Why::Use);
    ids.iter().fold(false, |woke, id| wake(app, id) | woke)
}

/// Whether a panel launcher (`+` menu, empty side pane, or open New tab view) shows for `session`,
/// so `panels::asleep_launchers` never wakes dormant plugins while side/bottom panes are closed.
pub(crate) fn launchers_visible(app: &App, session: &str) -> bool {
    if app.narrow() {
        return false;
    }
    let side_state = app.kernel.slots.untracked(&crate::panels::SIDE);
    if matches!(side_state.menu, crate::panels::SideMenu::Add { .. }) {
        return true;
    }
    let root = app.panel_root(session);
    let bottom_adding = side_state.sessions.get(root).is_some_and(|st| st.bottom_open)
        && side_state
            .adding
            .iter()
            .any(|n| n.session_id == root && n.pane == crate::panels::SessionPane::Bottom);
    bottom_adding || super::dormant::shows_launchers(app, session)
}

/// Records the active session as confirmed no-goal when `goal` sleeps after sitting idle on a
/// live, connected session with a fresh evaluated `None` pill answer.
pub(super) fn note_goal_slept(app: &App) {
    if !connected(app) {
        return;
    }
    let crate::Route::Session { id: session, .. } = rune::Tracked::untracked(&app.route) else {
        return;
    };
    let srv = active_server_id(app);
    let event = GoalEvent::Note { server_id: srv, session_id: session, standing: GoalStanding::None, now: *app.clock };
    goal_step(rune::Tracked::untracked(&app.plugins).as_ref(), event);
}

/// Discards pre-reconnect buffered `rpc.hittab.goal.changed` events for `server`, clears cached
/// no-goal entries for `server`, and wakes dormant `goal` when a session on `server` is active.
pub(crate) fn invalidate_goal_server(app: &App, server: &hittab_kit::servers::ServerKey) {
    let srv = server_id_str(server);
    let plugins = rune::Tracked::untracked(&app.plugins);
    bump_goal_epoch_host(plugins);
    if let Some(asleep) = plugins.dormant.asleep.get("goal") {
        asleep
            .events
            .borrow_mut()
            .retain(|(s, ty, _)| !(s == srv && ty == "rpc.hittab.goal.changed"));
    }
    goal_step(plugins, GoalEvent::InvalidateServer { server_id: srv });
    if plugins.dormant.asleep.contains_key("goal")
        && connected(app)
        && app.active_session_id().is_some()
        && server == crate::servers::runtime::active(app)
    {
        super::dormant::want_now(app, "goal");
    }
}

/// Approximate heap bytes retained by `badge_scopes`.
#[cfg(feature = "perf-monitor")]
pub(super) fn badge_scopes_bytes(scopes: &BTreeMap<String, (String, String)>) -> usize {
    let base = scopes.len().saturating_mul(std::mem::size_of::<(String, (String, String))>());
    scopes.iter().fold(base, |total, (id, (srv, dir))| {
        [id, srv, dir].into_iter().fold(total, |t, s| t.saturating_add(s.capacity()))
    })
}

/// Records or clears the `(server_id, composer_directory)` scope for `plugin`'s published model
/// badges / Go usage so retained entries are never shown in a different workspace while dormant.
pub(crate) fn note_badge_scope(app: &App, plugin: &str) {
    let plugins = rune::Tracked::untracked(&app.plugins);
    let has_any = plugins.model_badges.contains_key(plugin) || plugins.go_usage.contains_key(plugin);
    let mut scopes = plugins.dormant.active.badge_scopes.borrow_mut();
    if has_any {
        let srv = active_server_id(app);
        let dir = app.composer_directory();
        if let Some((cur_srv, cur_dir)) = scopes.get_mut(plugin) {
            if cur_srv.as_str() != srv {
                cur_srv.clear();
                cur_srv.push_str(srv);
            }
            if *cur_dir != dir {
                *cur_dir = dir;
            }
        } else {
            scopes.insert(plugin.to_owned(), (srv.to_owned(), dir));
        }
    } else {
        scopes.remove(plugin);
    }
}

/// Clears retained `model_badges` / `go_usage` for any dormant plugin whose recorded
/// `(server_id, directory)` scope no longer matches the active composer workspace.
pub(crate) fn prune_mismatched_badges(app: &mut App) {
    let plugins = rune::Tracked::untracked(&app.plugins);
    let scopes = plugins.dormant.active.badge_scopes.borrow();
    if scopes.is_empty() {
        return;
    }
    let cur_srv = active_server_id(app);
    let cur_dir = app.composer_directory();
    let stale: Vec<String> = scopes
        .iter()
        .filter(|(id, (srv, dir))| {
            plugins.dormant.asleep.contains_key(id.as_str())
                && (srv.as_str() != cur_srv || dir.as_str() != cur_dir)
        })
        .map(|(id, _)| id.clone())
        .collect();
    drop(scopes);
    for id in stale {
        app.plugins.clear_model_badges(&id, None);
    }
}

/// Whether plugin `i`'s composer pills keep it awake on `session`. Bundled `goal` stays pinned
/// while disconnected (`reconnect::down`, preventing unrecorded sleep/wake churn), whenever
/// `pill_answers` has a missing or stale version (`composer_pill_fresh`), or while any pill is
/// visible; it sleeps only once evaluated fresh as `None`.
pub(super) fn has_visible_composer_pill(
    app: &App,
    i: usize,
    id: &str,
    session: &str,
    record: &hittab_plugin_runtime::dormant::Record,
) -> bool {
    if !record.window.get("composer_pills").is_some_and(|es| !es.is_empty()) {
        return false;
    }
    if id != "goal" {
        return true;
    }
    if app.live()
        && (crate::reconnect::down(app)
            || crate::session::meta::open::is_side_effects_armed(app, crate::servers::runtime::active(app), session))
    {
        return true;
    }
    let plugins = rune::Tracked::untracked(&app.plugins);
    let p = &plugins.list[i];
    let c = p.half.contribs.borrow();
    if c.composer_pills.is_empty() {
        return false;
    }
    let directory = app.composer_pill_directory(session);
    let answers = plugins.pill_answers.borrow();
    c.composer_pills.iter().any(|pill| {
        answers
            .iter()
            .find(|((k, sid), e)| {
                *k == pill.key
                    && sid == session
                    && crate::plugin_host::ui::slots::composer_pill_fresh(app, p, directory, e)
            })
            .is_none_or(|(_, e)| e.value.is_some())
    })
}

fn event_payload(data: &serde_json::Value) -> &serde_json::Value {
    if data.is_object()
        && data.get("sessionID").is_none()
        && let Some(inner) = data.get("data").filter(|v| v.is_object())
    {
        return inner;
    }
    data
}

/// Whether dormant `usage` has retained Console model budgets or HitTab Go usage that should
/// refresh on `session.execution.succeeded` (startup `ensureLimitsForActiveModel()` handles
/// Console-served models, and catch-up `session.execution.succeeded` handles Go-only models).
fn usage_should_wake_on_execution(app: &App) -> bool {
    let plugins = rune::Tracked::untracked(&app.plugins);
    plugins
        .model_badges
        .get("usage")
        .is_some_and(|(_, m)| m.values().any(|(_, _, left)| left.is_some()))
        || plugins.go_usage.contains_key("usage")
}

/// Buffers server event `(server_id, ty, data)` in `dormant.catch_up[id]` for a deferred plugin
/// still queued in `boot.later()` (bounded to `MAX_DEFERRED_EVENTS`), so a live event that wakes
/// the plugin (such as `rpc.hittab.goal.changed`) is delivered once it starts.
pub(crate) fn buffer_deferred_event(
    app: &mut App,
    id: &str,
    server_id: &str,
    ty: &str,
    data: &std::sync::Arc<serde_json::Value>,
) {
    const MAX_DEFERRED_EVENTS: usize = 256;
    if rune::Tracked::untracked(&app.plugins).is_disabled(id) {
        return;
    }
    let entry = app.plugins.dormant.catch_up.entry(id.to_owned()).or_default();
    if entry.len() >= MAX_DEFERRED_EVENTS {
        let (_, _, old) = entry.remove(0);
        crate::plugin_host::drop_arc_value_off_ui(old);
    }
    entry.push((server_id.to_owned(), ty.to_owned(), std::sync::Arc::clone(data)));
}

/// Handles dormant wake and invalidation triggers for `rpc.hittab.goal.changed`,
/// `session.execution.succeeded`, and credential/integration changes.
pub(crate) fn on_server_event(app: &mut App, srv: &str, ty: &str, data: &serde_json::Value) {
    match ty {
        "rpc.hittab.goal.changed" => {
            let payload = event_payload(data);
            let sid = payload.get("sessionID").and_then(serde_json::Value::as_str);
            let standing = payload.get("goal").and_then(GoalStanding::of);
            let is_null_goal = standing == Some(GoalStanding::None);
            let plugins = rune::Tracked::untracked(&app.plugins);
            let goal_waiting = plugins.dormant.asleep.contains_key("goal") || plugins.is_deferred("goal");
            bump_goal_epoch_host(plugins);
            let event = match (sid, standing) {
                (Some(s), Some(standing)) if !is_null_goal || connected(app) => {
                    GoalEvent::Note { server_id: srv, session_id: s, standing, now: *app.clock }
                }
                (Some(s), _) => GoalEvent::InvalidateSession { server_id: srv, session_id: s },
                (None, _) => GoalEvent::InvalidateServer { server_id: srv },
            };
            goal_step(plugins, event);
            if goal_waiting
                && !is_null_goal
                && is_desired_server(app, srv)
                && sid.is_none_or(|s| app.active_session_id() == Some(s))
            {
                super::dormant::want_now(app, "goal");
            }
        }
        "session.execution.succeeded" => {
            let sid = event_payload(data).get("sessionID").and_then(serde_json::Value::as_str);
            if rune::Tracked::untracked(&app.plugins).dormant.asleep.contains_key("usage")
                && usage_should_wake_on_execution(app)
                && is_desired_server(app, srv)
                && sid.is_some()
                && sid == app.active_session_id()
            {
                super::dormant::want_now(app, "usage");
            }
        }
        "credential.switched" | "credential.updated" | "integration.updated"
            if is_desired_server(app, srv) =>
        {
            let plugins = rune::Tracked::untracked(&app.plugins);
            let asleep_with_badges = plugins.dormant.asleep.contains_key("usage")
                && (plugins.model_badges.contains_key("usage")
                    || plugins.go_usage.contains_key("usage"));
            if asleep_with_badges {
                app.plugins.clear_model_badges("usage", None);
            }
        }
        _ => {}
    }
}
