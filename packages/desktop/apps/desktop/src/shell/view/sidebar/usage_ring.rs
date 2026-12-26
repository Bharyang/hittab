//! What is left of the HitTab plan, as a small ring beside the profile. Resting the pointer on it
//! says each limit; pressing it opens them over the ring with the way to manage usage.

use crate::popup::{self, Item, Menu, MenuButton as _};
use hittab_i18n::t;
use hittab_plugin_runtime::ui_nodes::ring_icons;
use hittab_ui::go_meter::{GoUsage, go_rows, window_label};

use super::*;

pub(super) const ANCHOR: &str = "sidebar-usage";
const SIZE: f32 = 18.0;
const VIEW: f32 = 18.0;
const STROKE: f32 = 2.0;
/// At or under this much left, the ring turns red.
const LOW: u32 = 15;

/// The plan's allowance, once its server has said it.
fn allowance(s: &App) -> Option<GoUsage> {
    let pages = s.kernel.slots.get(&crate::settings::SETTINGS_PAGES);
    pages.go_usage.by_server.get(&pages.server.key).copied()
}

/// The company that can read this person's chats, as they agreed.
pub(super) fn team(s: &App) -> Option<&crate::settings::pages::go_usage::Team> {
    let pages = s.kernel.slots.get(&crate::settings::SETTINGS_PAGES);
    pages.go_usage.teams.get(&pages.server.key).filter(|_| profile::account(s).is_some())
}

/// Reads the allowance once an account is known to be signed in.
pub(crate) fn load(s: &mut App) {
    if profile::account(s).is_some() {
        crate::settings::pages::go_usage::ensure(s);
    }
}

/// How much is left of a window that is `percent` used.
fn left(percent: f64) -> u32 {
    (100.0 - percent).clamp(0.0, 100.0).round() as u32
}

/// Each limit's name and what is left of it.
fn limits(go: &GoUsage) -> impl Iterator<Item = (String, u32)> {
    go_rows(go).into_iter().map(|r| {
        let share = if r.meter.limited { 0 } else { left(r.meter.percent) };
        (t!("rune.usage.limit", window = window_label(r.window)), share)
    })
}

/// What the ring draws: the share left of the limit that runs out first.
pub(super) fn stamp(s: &App) -> (Option<u32>, bool) {
    (allowance(s).and_then(|go| limits(&go).map(|(_, n)| n).min()), s.popup.open_at(ANCHOR))
}

pub(super) fn view(s: &App, p: &Pal) -> El {
    let (lowest, open) = stamp(s);
    let (track, arc) = ring_icons(VIEW, STROKE, lowest.unwrap_or(0));
    let place = |e: El| e.pin(Some(0.0), Some(0.0), None, None);
    let ink = if lowest.is_some_and(|n| n <= LOW) { p.danger } else { session_view::style::busy_ink(&crate::palette::kit(p)) };
    let ring = el()
        .size(SIZE, SIZE)
        .children(track.map(|i| place(icon(i, SIZE).color(p.q.layer4))))
        .children(arc.map(|i| place(icon(i, SIZE).color(ink))));
    let button = row()
        .key(ANCHOR)
        .role("button")
        .label(t!("usage.title"))
        .expanded(open)
        .size(34.0, 34.0)
        .center()
        .radius(17.0)
        .focus_inset(p)
        .fill(if open { p.pressed } else { Color::TRANSPARENT })
        .hover(if open { p.pressed } else { p.hover })
        .press(p.pressed)
        .menu_button(ANCHOR, open_menu)
        .child(ring);
    if open {
        return button;
    }
    let told = match allowance(s) {
        Some(go) => limits(&go).fold(button.help(t!("usage.title")), |b, (name, n)| b.help_row(format!("{name}: {}", t!("rune.usage.left", percent = n)))),
        None => button.help(t!("usage.title")).help_row(empty_words(s)),
    };
    told.help_above()
}

fn empty_words(s: &App) -> &'static str {
    if profile::account(s).is_some() { t!("rune.usage.none") } else { t!("rune.usage.signIn") }
}

fn open_menu(s: &mut App, tx: &mut Tx) {
    popup::open_drawn(s, menu(s), ANCHOR, tx, |s: &mut App, picked, tx| match picked {
        Some("manage") => {
            crate::plugin_host::run_command(s, "usage.view", tx);
        }
        Some("connect") => crate::account::open(s, tx),
        _ => {}
    });
}

fn menu(s: &App) -> Menu {
    let menu = Menu::new(t!("usage.title")).above().gap(6.0).min_width(232.0);
    let Some(account) = profile::account(s) else {
        return menu
            .item(Item::new("empty", empty_words(s)).detail())
            .separator()
            .item(Item::new("connect", t!("rune.account.signInOrCreate")));
    };
    let menu = menu.group(t!("rune.usage.source", name = account));
    let menu = match allowance(s) {
        Some(go) => limits(&go).fold(menu, |m, (name, n)| m.item(Item::new(name.clone(), name).hint(t!("rune.usage.left", percent = n)).detail())),
        None => menu.item(Item::new("empty", empty_words(s)).detail()),
    };
    menu.separator().item(Item::new("manage", t!("rune.usage.manage")))
}

// The ring with a plan's numbers, its menu, and the profile's menu.
#[cfg(all(not(target_arch = "wasm32"), feature = "stories"))]
mod scenes {
    use super::*;
    use hittab_kit::integration::{Connection, Integration};
    use hittab_ui::go_meter::GoWindow;

    fn signed_in(s: &mut App, weekly: f64) {
        crate::scenes::open_scene(s);
        s.finish_stream();
        let connection = Connection { credential: true, id: "cred-sample".into(), label: "Sample account".into(), method: "oauth".into(), status: None, identity: None };
        s.seed_catalogs(vec![Integration { id: "hittab".into(), name: "HitTab".into(), connections: vec![connection], ..Default::default() }], vec![]);
        let window = |percent| GoWindow { percent, limited: false, resets_at: 0 };
        let go = GoUsage { rolling: window(35.0), weekly: window(weekly), monthly: window(48.0) };
        let pages = s.kernel.slots.get_mut(&crate::settings::SETTINGS_PAGES);
        let key = pages.server.key.clone();
        pages.go_usage.by_server.insert(key, go);
    }

    rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
        ("usage-ring", |s| signed_in(s, 40.0)),
        ("usage-ring-low", |s| { signed_in(s, 90.0); open_menu(s, &mut Tx::default()); }),
        ("usage-ring-signed-out", |s| { crate::scenes::open_scene(s); s.finish_stream(); open_menu(s, &mut Tx::default()); }),
        ("profile-menu", |s| { signed_in(s, 40.0); profile::open_menu(s, &mut Tx::default()); }),
        ("profile-team", |s| {
            signed_in(s, 40.0);
            let pages = s.kernel.slots.get_mut(&crate::settings::SETTINGS_PAGES);
            let key = pages.server.key.clone();
            pages.go_usage.teams.insert(key, crate::settings::pages::go_usage::Team { company: "Maple Bakery".into(), url: "https://hittab.com/console".into() });
            profile::open_menu(s, &mut Tx::default());
        }),
    ]);
}
