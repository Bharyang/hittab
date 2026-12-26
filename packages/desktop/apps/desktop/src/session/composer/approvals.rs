//! How this project's actions are approved, picked beside the composer's + (Ask for approval, Approve
//! for me, Full access). The server keeps the choice and holds every chat of the project to it,
//! subagents included (`/api/experimental/permission/mode`).

use std::collections::HashMap;
use std::time::Duration;

use hittab_i18n::t;
use hittab_kernel::Slot;
use hittab_kit::integration::location_query;
use hittab_kit::servers::ServerKey;
use hittab_ui::focus::FocusExt;
use hittab_ui::palette::Pal;
use hittab_ui::popup::{self, Item, Menu, MenuButton as _};
use rune::{El, Tx, icon, row, text};
use rune_theme_opencode::icons as ic;
use serde_json::{Value, json};

use crate::jobs::Apply;
use crate::view::UI;
use crate::{App, Route};

const PATH: &str = "/api/experimental/permission/mode";
const ANCHOR: &str = "composer-approvals";
/// The menu's row for no choice of its own.
const SETTINGS: &str = "settings";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Mode {
    Ask,
    Careful,
    Full,
}

impl Mode {
    const ALL: [Self; 3] = [Self::Ask, Self::Careful, Self::Full];

    fn name(self) -> &'static str {
        match self {
            Self::Ask => "ask",
            Self::Careful => "careful",
            Self::Full => "full",
        }
    }

    fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|x| x.name() == name)
    }

    fn label(self) -> &'static str {
        match self {
            Self::Ask => t!("rune.approvals.ask"),
            Self::Careful => t!("rune.approvals.careful"),
            Self::Full => t!("rune.approvals.full"),
        }
    }

    fn about(self) -> &'static str {
        match self {
            Self::Ask => t!("rune.approvals.ask.about"),
            Self::Careful => t!("rune.approvals.careful.about"),
            Self::Full => t!("rune.approvals.full.about"),
        }
    }
}

/// What is known of one folder.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Known {
    Asked,
    /// None when only the rules in Settings decide.
    Is(Option<Mode>),
    /// The person's pick, on its way to the server, and what it takes the place of.
    Saving { to: Option<Mode>, from: Option<Mode> },
    /// The server is too old, or couldn't be asked.
    Missing,
}

/// A folder on a server.
pub(crate) type Place = (ServerKey, String);

#[derive(Default)]
pub struct Approvals(HashMap<Place, Known>);

pub(crate) static APPROVALS: Slot<Approvals> = Slot::new();

pub(crate) fn place(s: &App) -> Place {
    let dir = match rune::Tracked::untracked(&s.route) {
        Route::Session { id, .. } => s.session_untracked(id).map(|x| x.directory.clone()).unwrap_or_default(),
        _ => s.draft_dir().to_owned(),
    };
    (crate::servers::runtime::active(s).clone(), dir)
}

fn known(s: &App) -> Option<Known> {
    s.kernel.slots.get(&APPROVALS).0.get(&place(s)).copied()
}

fn set(s: &mut App, at: Place, known: Known) {
    s.kernel.slots.get_mut(&APPROVALS).0.insert(at, known);
}

/// The choice in force here. The app's own auto-accept answers like Full access.
pub(crate) fn current(s: &App) -> Option<Mode> {
    let own = match known(s) {
        Some(Known::Is(mode) | Known::Saving { to: mode, .. }) => mode,
        Some(Known::Asked | Known::Missing) | None => None,
    };
    own.or_else(|| s.auto_accepting().then_some(Mode::Full))
}

fn shown(s: &App) -> bool {
    matches!(known(s), Some(Known::Is(_) | Known::Saving { .. }))
}

/// What the button shows, for the regions it is drawn in.
pub(crate) fn stamp(s: &App) -> (bool, Option<Mode>, bool) {
    (shown(s), current(s), s.popup.open_at(ANCHOR))
}

fn read(answer: &Value) -> Known {
    match &answer["data"]["mode"] {
        Value::Null if answer["data"].is_object() => Known::Is(None),
        Value::String(name) => Mode::parse(name).map_or(Known::Missing, |x| Known::Is(Some(x))),
        _ => Known::Missing,
    }
}

/// Reads the open folder's choice the first time it is shown.
pub(crate) fn poll(s: &mut App) {
    if !s.live() || !crate::account::listed(s) {
        return;
    }
    let at = place(s);
    if at.1.is_empty() || s.kernel.slots.try_untracked(&APPROVALS).is_some_and(|x| x.0.contains_key(&at)) {
        return;
    }
    set(s, at.clone(), Known::Asked);
    s.job_after_async(Duration::ZERO, move |srv| async move {
        let answer = srv.call("GET", &format!("{PATH}{}", location_query(Some(&at.1))), None).await;
        Box::new(move |s: &mut App, tx: &mut Tx| {
            tx.instant();
            set(s, at, answer.map_or(Known::Missing, |x| read(&x)));
        }) as Apply
    });
}

fn pick(s: &mut App, to: Option<Mode>, tx: &mut Tx) {
    tx.instant();
    let at = place(s);
    let from = match known(s) {
        Some(Known::Is(mode)) => mode,
        // One change at a time, so the last one asked for is the last one saved.
        _ => return,
    };
    // The app's own auto-accept is the other way to Full access, and would outlast this choice.
    if to != Some(Mode::Full) && s.auto_accepting() {
        s.toggle_auto_accept_plain(tx);
    }
    if from == to {
        return;
    }
    set(s, at.clone(), Known::Saving { to, from });
    s.job_after_async(Duration::ZERO, move |srv| async move {
        let body = json!({ "mode": to.map(Mode::name) });
        let answer = srv.call("PUT", &format!("{PATH}{}", location_query(Some(&at.1))), Some(body)).await;
        Box::new(move |s: &mut App, tx: &mut Tx| {
            tx.instant();
            if let Err(why) = &answer {
                crate::status_toast::fail(s, t!("common.requestFailed"), why);
            }
            set(s, at, Known::Is(if answer.is_ok() { to } else { from }));
        }) as Apply
    });
}

/// The auto-accept shortcut where a choice is in force: it goes between Full access and Settings,
/// since the app no longer answers for a project that asks. False leaves it to auto-accept.
pub(crate) fn toggle(s: &mut App, tx: &mut Tx) -> bool {
    let Some(Known::Is(Some(mode))) = known(s) else { return false };
    pick(s, (mode != Mode::Full).then_some(Mode::Full), tx);
    true
}

fn open(s: &mut App, tx: &mut Tx) {
    let now = current(s);
    let own = matches!(known(s), Some(Known::Is(Some(_))));
    let modes = Mode::ALL.map(|x| Item::new(x.name(), x.label()).about(x.about()).checked(now == Some(x)).warning(x == Mode::Full));
    let settings = Item::new(SETTINGS, t!("rune.approvals.settings")).about(t!("rune.approvals.settings.about")).checked(!own && now.is_none());
    let undo = crate::undo_cover::row(s);
    let mut menu = Menu::new(t!("rune.approvals.title")).above().group(t!("rune.approvals.title")).items(modes).separator().item(settings);
    if let Some(undo) = undo {
        menu = menu.separator().item(undo);
    }
    popup::open_drawn(s, menu, ANCHOR, tx, |s: &mut App, picked, tx| match picked {
        Some(SETTINGS) => pick(s, None, tx),
        Some(name) => {
            if let Some(mode) = Mode::parse(name) {
                pick(s, Some(mode), tx);
            }
        }
        None => {}
    });
}

fn label(s: &App) -> &'static str {
    current(s).map_or(t!("rune.approvals.none"), Mode::label)
}

/// The button's width in the toolbar, which the pickers beside it fold around.
pub(crate) fn width(s: &App) -> f32 {
    if !shown(s) {
        return 0.0;
    }
    if !s.layout.narrow.sm() {
        return 28.0;
    }
    8.0 + 16.0 + 6.0 + crate::view::narrow::text_w(label(s), UI) + 10.0
}

pub(crate) fn trigger(s: &App, p: &Pal) -> Option<El> {
    if !shown(s) {
        return None;
    }
    let open_now = s.popup.open_at(ANCHOR);
    let label = label(s);
    // Full access stands out: nothing asks before it happens.
    let ink = if current(s) == Some(Mode::Full) { p.caution() } else { p.muted };
    let narrow = !s.layout.narrow.sm();
    let mut b = row()
        .key(ANCHOR)
        .role("button")
        .label(format!("{}: {label}", t!("rune.approvals.title")))
        .expanded(open_now)
        .h(28.0)
        .w(width(s))
        .gap(6.0)
        .center_y()
        .radius(6.0)
        .focus_inset(p)
        .hover(p.hover)
        .press(p.pressed)
        .help(t!("rune.approvals.title"))
        .help_above()
        .menu_button(ANCHOR, open)
        .child(icon(&ic::SHIELD, 16.0).color(ink));
    b = if narrow { b.pl(6.0) } else { b.pl(8.0).child(text(label).font(UI).color(ink)) };
    if open_now {
        b = b.fill(p.pressed);
    }
    Some(b)
}

/// Shows `mode` as the server's answer, for the app's sample screens.
#[cfg(not(target_arch = "wasm32"))]
fn seed(s: &mut App, mode: Mode) {
    let at = place(s);
    set(s, at, Known::Is(Some(mode)));
}

/// The menu open, for the app's sample screens.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn open_scene(s: &mut App) {
    seed(s, Mode::Careful);
    open(s, &mut Tx::default());
}

#[cfg(not(target_arch = "wasm32"))]
rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
    ("composer-approvals", |s| {
        crate::scenes::open_scene(s);
        s.finish_stream();
        open_scene(s);
    }),
    ("composer-approvals-full", |s| {
        crate::scenes::open_scene(s);
        s.finish_stream();
        seed(s, Mode::Full);
    }),
]);
