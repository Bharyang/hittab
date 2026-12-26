//! The chat header's one menu for what opens beside the chat: Changes, Files, Terminal, Browser and
//! what other plugins offer, the chat's details, then Run, Commit and pull requests, and the other projects it can move to. The panel in view is checked,
//! and picking it again closes it.

use hittab_i18n::t;
use hittab_ui::focus::FocusExt;
use hittab_ui::palette::Pal;
use hittab_ui::popup::{self, Align, Item, Menu, MenuButton as _};
use rune::{El, Tx, icon, row};
use rune_theme_opencode::icons as ic;

use crate::App;
use crate::panels::SessionPane;

const ANCHOR: &str = "panel-menu";
const DETAILS: &str = "details";
const RUN: &str = "run";
const PUBLISH: &str = "publish";
const PULLS: &str = "pulls";
const SECRETS: &str = "secrets";
const TERMINAL: &str = "terminal";
const W: f32 = 240.0;

/// The built-in panels, in the menu's order.
const ORDER: [&str; 4] = ["review", "file", TERMINAL, "browser"];

/// Our own name for a built-in panel.
fn name(plugin: &str) -> Option<&'static str> {
    match plugin {
        "review" => Some(t!("rune.panelMenu.changes")),
        "file" => Some(t!("rune.panelMenu.files")),
        TERMINAL => Some(t!("rune.panelMenu.terminal")),
        "browser" => Some(t!("rune.panelMenu.browser")),
        _ => None,
    }
}

/// The pane that has one of `plugin`'s tabs in view.
pub(super) fn pane_of(s: &App, plugin: &str) -> Option<SessionPane> {
    [(SessionPane::Side, s.side_open()), (SessionPane::Split, s.side_open()), (SessionPane::Bottom, s.bottom_open())]
        .into_iter()
        .find(|(pane, open)| *open && s.pane_shown_tab(*pane).is_some_and(|key| key.split(':').next() == Some(plugin)))
        .map(|(pane, _)| pane)
}

pub(crate) fn is_open(s: &App) -> bool {
    s.popup.open_at(ANCHOR)
}

fn menu(s: &App) -> Menu {
    let mut menu = Menu::new(t!("rune.panelMenu.title")).align(Align::End).min_width(W).group(t!("rune.panelMenu.title"));
    if !s.narrow()
        && let Some(region) = s.resolve_side_region()
    {
        let mut entries: Vec<_> = region.launchers.iter().collect();
        entries.sort_by_key(|(plugin, desc, _)| (ORDER.iter().position(|x| x == plugin).unwrap_or(ORDER.len()), desc.order));
        for (plugin, desc, _) in entries {
            let caps = if *plugin == TERMINAL { crate::keymap::TERMINAL_TOGGLE.keycaps() } else { desc.keycaps(s) };
            let title = name(plugin).map_or_else(|| desc.title.clone(), str::to_owned);
            let item = Item::new(format!("{plugin}:{}", desc.id), title);
            menu = menu.item(item.icon(desc.icon.clone()).keycaps(caps).checked(pane_of(s, plugin).is_some()));
        }
    }
    if let Some(caps) = crate::view::details_keys(s) {
        menu = menu.item(Item::new(DETAILS, t!("rune.panelMenu.details")).icon(&ic::CHECKLIST).keycaps(caps.to_vec()));
    }
    if crate::run::can_open(s) {
        menu = menu
            .separator()
            .item(Item::new(RUN, t!("rune.panelMenu.run")).icon(&crate::run::PLAY))
            .item(Item::new(PUBLISH, t!("rune.panelMenu.publish")).icon(&ic::BRANCH))
            .item(Item::new(PULLS, t!("rune.pulls.title")).icon(&crate::pulls::ICON))
            .item(Item::new(SECRETS, t!("rune.secrets.title")).icon(&crate::secrets::ICON));
    }
    if let Some(projects) = crate::session::menu::move_project::submenu(s) {
        menu = menu.separator().submenu_icon("move", t!("rune.move.title"), &ic::FOLDER, projects);
    }
    menu
}

fn open(s: &mut App, tx: &mut Tx) {
    tx.instant();
    popup::open_drawn(s, menu(s), ANCHOR, tx, |s: &mut App, picked, tx| match picked {
        Some(DETAILS) => {
            crate::plugin_host::commands::run_command(s, "details.toggle", tx);
        }
        Some(RUN) => crate::run::open(s, tx),
        Some(PUBLISH) => crate::publish::open(s, tx),
        Some(PULLS) => crate::pulls::open(s, tx),
        Some(SECRETS) => crate::secrets::open(s, tx),
        Some(entry) if crate::session::menu::move_project::pick(s, entry, tx) => {}
        Some(entry) => pick(s, entry, tx),
        None => {}
    });
}

fn pick(s: &mut App, entry: &str, tx: &mut Tx) {
    let Some((plugin, id)) = entry.split_once(':') else { return };
    match pane_of(s, plugin) {
        Some(SessionPane::Bottom) => return s.toggle_bottom_region(tx),
        Some(SessionPane::Side | SessionPane::Split) => return s.toggle_side_region(tx),
        None => {}
    }
    // The terminals already running come back, rather than a new one starting each time.
    if plugin == TERMINAL {
        return s.toggle_terminal(tx);
    }
    let launch = s.resolve_side_region().and_then(|r| r.launchers.iter().find(|(p, d, _)| *p == plugin && d.id == id).map(|(_, d, l)| (d.id, *l)));
    if let Some((id, launch)) = launch {
        launch.run(s, id, SessionPane::Side, tx);
    }
}

/// The button, at the end of the chat header's actions.
pub(crate) fn button(s: &App, p: &Pal) -> El {
    let open_now = is_open(s);
    let ink = if open_now { p.icon } else { p.icon_muted };
    let b = row()
        .key(ANCHOR)
        .role("button")
        .label_static(t!("rune.panelMenu.title"))
        .expanded(open_now)
        .h(28.0)
        .pl(6.0)
        .pr(4.0)
        .gap(2.0)
        .center_y()
        .radius(6.0)
        .focus_inset(p)
        .fill(if open_now { p.pressed } else { rune::Color::TRANSPARENT })
        .hover(if open_now { rune::Color::TRANSPARENT } else { p.hover })
        .press(p.pressed)
        .menu_button(ANCHOR, open)
        .child(icon(&ic::LAYOUT_BOTTOM, 16.0).color(ink))
        .child(icon(&ic::CHEVRON_DOWN, 14.0).color(ink));
    if open_now { b } else { b.help(t!("rune.panelMenu.title")) }
}

#[cfg(not(target_arch = "wasm32"))]
rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
    ("header-panel-menu", |s| {
        crate::scenes::open_scene(s);
        s.finish_stream();
        for id in ["review", "file", TERMINAL, "browser", DETAILS] {
            crate::plugin_host::boot_builtin(s, id);
        }
        open(s, &mut Tx::default());
    }),
]);
