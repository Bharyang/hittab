//! The sidebar's Plugins, the connected tools under it, and More.

use hittab_i18n::t;
use hittab_kernel::Slot;
use hittab_kit::integration::{McpServer, McpStatus};
use hittab_kit::servers::ServerKey;
use hittab_ui::focus::FocusExt;
use hittab_ui::palette::Pal;
use hittab_ui::popup::{self, Item, Menu, MenuButton as _};
use rune::{El, Tx, row, text};
use rune_theme_opencode::icons as ic;

use crate::App;
use crate::settings::pages::{ExtensionsTab, Page};
use crate::view::UI;
use crate::view::sidebar::section_head;

const MORE: &str = "nav-more";
/// Tools named in the sidebar; the Plugins page has them all.
const SHOWN: usize = 5;

/// The server whose tools were asked for at launch.
static ASKED: Slot<Option<ServerKey>> = Slot::new_untracked_mut();

/// Reads the tools once a server is up, so they show without opening Settings. Events keep them
/// current after that.
pub(super) fn poll(s: &mut App) {
    if !s.live() || !crate::account::listed(s) {
        return;
    }
    let server = crate::servers::runtime::active(s);
    if s.kernel.slots.try_untracked(&ASKED).is_some_and(|x| x.as_ref() == Some(server)) {
        return;
    }
    let server = server.clone();
    *s.kernel.slots.get_or_default_mut_untracked(&ASKED) = Some(server);
    s.sync_mcp("");
}

fn listed(s: &App) -> impl Iterator<Item = &McpServer> {
    s.mcp_servers("").unwrap_or_default().iter().filter(|x| x.status != McpStatus::Disabled)
}

/// The tools a chat can use now.
pub(crate) fn connected(s: &App) -> impl Iterator<Item = &McpServer> {
    listed(s).filter(|x| x.status == McpStatus::Connected)
}

/// The service's own name for one connected from the Plugins page, else its name in the config.
pub(crate) fn title(name: &str) -> String {
    crate::settings::pages::addons::apps::title(name).to_owned()
}

/// How a message that uses the tool begins.
pub(crate) fn opening(name: &str) -> String {
    t!("rune.plugins.use", name = title(name))
}

pub(crate) fn open_plugins(s: &mut App, tx: &mut Tx) {
    open_tab(s, ExtensionsTab::Discover, tx);
}

fn open_tab(s: &mut App, tab: ExtensionsTab, tx: &mut Tx) {
    s.open_settings_page(Page::Extensions, tx);
    s.kernel.slots.get_mut(&crate::settings::SETTINGS_PAGES).tab = tab;
}

/// A connected tool starts a message with it; one that isn't yet opens where it signs in.
fn use_tool(s: &mut App, name: &str, tx: &mut Tx) {
    if !connected(s).any(|x| x.name == name) {
        return open_tab(s, ExtensionsTab::Mcps, tx);
    }
    if s.settings_open() || !s.has_composer() {
        s.new_session(tx);
    }
    if s.has_composer() {
        crate::add_menu::extra::start_text(s, &opening(name), tx);
    }
}

/// What the rows show, for the memo they are drawn in.
pub(super) fn stamp(s: &App) -> (Vec<(String, &'static str)>, bool) {
    (listed(s).take(SHOWN).map(|x| (x.name.clone(), x.status.name())).collect(), s.popup.open_at(MORE))
}

fn tool_row(p: &Pal, server: &McpServer) -> El {
    let (name, title) = (server.name.clone(), title(&server.name));
    row()
        .key(format!("nav-tool-{name}"))
        .role("button")
        .label(title.clone())
        .h(28.0)
        .w_full()
        .pl(24.0)
        .pr(8.0)
        .gap(8.0)
        .center_y()
        .radius(6.0)
        .focus_inset(p)
        .hover_group_focus()
        .hover(p.hover)
        .press(p.pressed)
        .child(hittab_ui::widgets::status_dot(p, server.status.name()))
        .child(section_head::fade(text(title).font(UI).color(p.faint).group_color(p.text), UI))
        .on_press(move |s: &mut App, tx: &mut Tx| use_tool(s, &name, tx))
}

pub(super) fn rows(s: &App, p: &Pal) -> Vec<El> {
    let plugins = super::action_btn(p, "nav-plugins", &ic::EXTENSIONS, t!("rune.plugins.title"), false).on_press(open_plugins);
    let open = s.popup.open_at(MORE);
    let more = super::action_btn(p, MORE, &ic::OUTLINE_DOTS, t!("rune.nav.more"), open)
        .has_popup(rune::HasPopup::Menu)
        .expanded(open)
        .menu_button(MORE, open_more);
    std::iter::once(plugins)
        .chain(listed(s).take(SHOWN).map(|x| tool_row(p, x)))
        .chain([more])
        .collect()
}

fn open_more(s: &mut App, tx: &mut Tx) {
    let menu = Menu::new(t!("rune.nav.more"))
        .min_width(200.0)
        .item(Item::new("review", t!("rune.nav.review")).icon(&ic::REVIEW).enabled(s.active_session_id().is_some()))
        .item(Item::new("skills", t!("rune.nav.skills")).icon(&ic::POST_SKILL))
        .item(Item::new("models", Page::Models.label()).icon(Page::Models.icon()))
        .item(Item::new("usage", t!("command.usage.view")).icon(&ic::WINDOW_ANALYTICS))
        .separator()
        .item(Item::new("customize", t!("rune.nav.customize")).icon(&ic::SLIDERS));
    popup::open_drawn(s, menu, MORE, tx, |s: &mut App, picked, tx| match picked {
        Some("review") => {
            crate::plugin_host::run_command(s, "review.open", tx);
        }
        Some("skills") => open_tab(s, ExtensionsTab::Skills, tx),
        Some("models") => s.open_settings_page(Page::Models, tx),
        Some("usage") => {
            crate::plugin_host::run_command(s, "usage.view", tx);
        }
        Some("customize") => crate::shell::navigation::customize::open(s, MORE, tx),
        _ => {}
    });
}
