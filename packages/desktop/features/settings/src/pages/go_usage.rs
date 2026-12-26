//! HitTab Go allowance on the connected HitTab Go row in Settings -> Providers
//! (`packages/app/src/settings/providers/go-usage.tsx`, `hittab#68413`).

use std::collections::HashMap;

use hittab_kit::servers::ServerKey;
use hittab_ui::go_meter::{self, GoUsage};
use hittab_ui::palette::Pal;
use rune::{Align, El, EscapeBand, Key, KeyEvent, Side, Tx};

use crate::host::SettingsHost;
use crate::jobs::{SettingsJob, SettingsRequest};

pub const OVERLAY_ID: &str = "dialog.settings.go_usage";
const TRIGGER_KEY: &str = "settings-go-usage-trigger";

/// A company that can read the chats its AI is used for, as the person agreed when they joined.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Team {
    pub company: Box<str>,
    /// Where they see what the company sees.
    pub url: Box<str>,
}

/// One answer of `GET /api/experimental/usage/limits`.
#[derive(Clone, Debug, Default)]
pub struct Loaded {
    pub go: Option<GoUsage>,
    pub team: Option<Team>,
}

pub(crate) fn parse(bytes: &[u8]) -> Result<Loaded, String> {
    let go = go_meter::parse_go_usage_bytes(bytes)?;
    // A team that can't be read hides the reminder, never the allowance.
    let answer: serde_json::Value = hittab_kit::json::from_slice(bytes).unwrap_or_default();
    let team = answer.get("data").unwrap_or(&answer).get("team").and_then(|team| {
        let words = |name: &str| team.get(name)?.as_str().map(Box::from);
        Some(Team { company: words("company")?, url: words("url")? })
    });
    Ok(Loaded { go, team })
}

/// Per-server cached Go usage allowance and popover state for Settings -> Providers.
#[derive(Default)]
pub struct State {
    pub by_server: HashMap<ServerKey, GoUsage>,
    pub teams: HashMap<ServerKey, Team>,
    /// Monotonic per-server generation so stale in-flight replies from a prior account or
    /// sign-out are discarded (`hittab#68413`).
    pub generation: HashMap<ServerKey, u64>,
    pub open: bool,
    pub view_all_active: bool,
}

/// Syncs `GET /api/experimental/usage/limits` for the active Settings server.
pub fn load(host: &mut dyn SettingsHost) {
    let key = host.settings_pages().server.key.clone();
    load_for(host, key);
}

/// Reads the allowance the first time an account is known; [`invalidate`] keeps it fresh after.
pub fn ensure(host: &mut dyn SettingsHost) {
    let key = host.settings_pages().server.key.clone();
    if !host.settings_pages().go_usage.generation.contains_key(&key) {
        load_for(host, key);
    }
}

fn load_for(host: &mut dyn SettingsHost, key: ServerKey) {
    let generation = {
        let g = host.settings_pages_mut().go_usage.generation.entry(key.clone()).or_insert(0);
        *g = g.wrapping_add(1);
        *g
    };
    let active_dir = host.active_session_directory();
    host.spawn_job(SettingsJob::ForServer {
        server: key.clone(),
        request: SettingsRequest::LoadGoUsage { key, active_dir, generation },
    });
}

/// Drops cached Go usage for `server`, bumps its generation to discard stale in-flight replies,
/// closes any open Go usage popover on `server`, and reloads what was read before.
pub fn invalidate(host: &mut dyn SettingsHost, server: &ServerKey) {
    // The ring beside the profile shows it all the time, so what was read once is read again.
    let shown = host.settings_pages().server.key == *server
        && host.settings_pages().go_usage.generation.contains_key(server);
    let close_popover = host.settings_pages().go_usage.open
        && host.settings_pages().server.key == *server;
    {
        let st = &mut host.settings_pages_mut().go_usage;
        st.by_server.remove(server);
        st.teams.remove(server);
        if let Some(g) = st.generation.get_mut(server) {
            *g = g.wrapping_add(1);
        }
    }
    if close_popover {
        close(host);
    }
    if shown {
        load_for(host, server.clone());
    }
}

/// Applies a completed `LoadGoUsage` reply if its generation still matches the latest request.
pub(crate) fn apply_loaded(host: &mut dyn SettingsHost, key: ServerKey, generation: u64, loaded: Option<Loaded>) {
    let current = host.settings_pages().go_usage.generation.get(&key).copied().unwrap_or(0);
    if generation != current {
        return;
    }
    // Without an answer the last known company stays: its reminder must not come and go with the connection.
    let (go, team) = match loaded {
        Some(Loaded { go, team }) => (go, team),
        None => (None, host.settings_pages().go_usage.teams.get(&key).cloned()),
    };
    let close_popover = go.is_none()
        && host.settings_pages().go_usage.open
        && host.settings_pages().server.key == key;
    let st = &mut host.settings_pages_mut().go_usage;
    match team {
        Some(team) => {
            st.teams.insert(key.clone(), team);
        }
        None => {
            st.teams.remove(&key);
        }
    }
    match go {
        Some(go) => {
            st.by_server.insert(key, go);
        }
        None => {
            st.by_server.remove(&key);
        }
    }
    if close_popover {
        close(host);
    }
}

/// Closes the Settings Go usage popover if open.
pub fn close(host: &mut dyn SettingsHost) {
    let was_open = host.settings_pages().go_usage.open;
    let st = &mut host.settings_pages_mut().go_usage;
    st.open = false;
    st.view_all_active = false;
    if was_open {
        host.on_overlay_closed(OVERLAY_ID);
    }
}

fn toggle(host: &mut dyn SettingsHost, tx: &mut Tx) {
    tx.instant();
    if host.settings_pages().go_usage.open {
        close(host);
    } else {
        let st = &mut host.settings_pages_mut().go_usage;
        st.open = true;
        st.view_all_active = false;
        host.on_overlay_opened(OVERLAY_ID, Some(TRIGGER_KEY.to_owned()));
    }
}

fn open_all(host: &mut dyn SettingsHost, tx: &mut Tx) {
    tx.instant();
    close(host);
    host.run_command("usage.view", tx);
}

/// Handles keyboard dismissal / selection while the Settings Go usage popover is open.
pub fn key(host: &mut dyn SettingsHost, ev: &KeyEvent, tx: &mut Tx) -> bool {
    if !host.settings_open() || !host.settings_pages().go_usage.open {
        return false;
    }
    match ev.key {
        Key::Escape => {
            tx.instant();
            close(host);
            tx.focus(TRIGGER_KEY, true);
            true
        }
        Key::Down | Key::Up | Key::Home | Key::End => {
            tx.instant();
            host.settings_pages_mut().go_usage.view_all_active = true;
            true
        }
        Key::Enter => {
            open_all(host, tx);
            true
        }
        Key::Text(ref t) if t == " " => {
            open_all(host, tx);
            true
        }
        _ => false,
    }
}

/// Inline Go meter trigger rendered on the connected `hittab-go` row once an allowance is known.
/// While `State::open` is true, its dismiss scrim and anchored popover portal inline into
/// `hittab_ui::portal::POPOVERS` so they escape Settings' scrollport without separate overlay
/// layer rendering.
pub fn trigger<H: SettingsHost + 'static>(s: &H, p: &Pal) -> Option<El> {
    let key = &s.settings_pages().server.key;
    let go = s.settings_pages().go_usage.by_server.get(key)?;
    let open = s.settings_pages().go_usage.open;
    let now_ms = s.now_minute_ms();
    let mut btn = go_meter::trigger::<H>(p, TRIGGER_KEY, go, now_ms, open, |s: &mut H, tx: &mut Tx| {
        toggle(s, tx);
    });
    if open {
        let active = s.settings_pages().go_usage.view_all_active;
        let surface = go_meter::popover::<H>(
            p,
            "settings-go-usage-popover",
            go,
            now_ms,
            active,
            |s: &mut H| {
                s.settings_pages_mut().go_usage.view_all_active = true;
            },
            |s: &mut H, tx: &mut Tx| {
                open_all(s, tx);
            },
        )
        .on_press(|_: &mut H| {})
        .escape_band(EscapeBand::POPOVER)
        .on_escape(|s: &mut H, tx: &mut Tx| {
            tx.instant();
            close(s);
            tx.focus(TRIGGER_KEY, true);
        });
        let scrim = crate::dismiss_scrim::<H>("settings-go-usage-scrim", |s: &mut H, tx: &mut Tx| {
            tx.instant();
            close(s);
        });
        let placed = surface
            .anchored_fit(TRIGGER_KEY, Side::Bottom, Align::End, 6.0)
            .anchored_round();
        btn = btn
            .portal(hittab_ui::portal::POPOVERS, scrim)
            .portal(hittab_ui::portal::POPOVERS, placed);
    }
    Some(btn)
}
