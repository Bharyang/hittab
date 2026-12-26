//! The profile at the sidebar's foot: who is signed in, and a menu over it with everything about
//! the app rather than the open chat (settings, appearance, usage, shortcuts, help, the account).

use crate::popup::{self, Item, Menu, MenuButton as _};
use crate::settings::pages::Page;

use crate::settings::Scheme;
use hittab_i18n::t;

use super::*;

pub(super) const ANCHOR: &str = "sidebar-profile";
const NAME: TextStyle = TextStyle::new(13.0, 530.0).lh(16.0);
const PLAN: TextStyle = TextStyle::new(11.0, 440.0).lh(14.0);

/// The HitTab account's label, once its server's integrations are read and one is signed in.
pub(super) fn account(s: &App) -> Option<String> {
    crate::account::email(s)
}

/// The row: an initial in a circle, the name over the sign-in's state, and the menu's chevron.
pub(super) fn row_view(s: &App, p: &Pal) -> El {
    let open = s.popup.open_at(ANCHOR);
    let account = account(s);
    // Only an account is ever named here: the computer's own user would look like someone signed in.
    // Nothing is claimed until the sign-ins are read.
    let signed_in = account.is_some();
    let (name, state) = match account {
        // Someone whose company reads their chats is never left to forget it.
        Some(email) => (email, Some(usage_ring::team(s).map_or_else(|| t!("rune.profile.account").to_owned(), |team| t!("rune.profile.team", company = team.company)))),
        None if crate::account::signed_out(s) => (t!("rune.profile.signedOut").to_owned(), None),
        None if crate::launch::offline(s) => ("HitTab".to_owned(), Some(t!("rune.profile.offline").to_owned())),
        None => ("HitTab".to_owned(), None),
    };
    let initial: String = name.chars().next().map(|c| c.to_uppercase().collect()).unwrap_or_default();
    let (fill, _) = p.avatars[7];
    let avatar = el()
        .size(26.0, 26.0)
        .radius(13.0)
        .center()
        .fill(if signed_in { fill } else { p.hover })
        .child(if signed_in {
            text(initial).font(TextStyle::new(12.0, 600.0).lh(16.0)).color(p.avatar_fg)
        } else {
            icon(&ic::GLOBE, 14.0).color(p.icon_muted)
        });
    let words = col()
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .child(text(name.clone()).font(NAME).color(p.text).truncate())
        .children(state.map(|state| text(state).font(PLAN).color(p.muted).truncate()));
    let update = update_button::view(s, p);
    let button = row()
        .key(ANCHOR)
        .role("button")
        .label(name)
        .expanded(open)
        .grow(1.0)
        .shrink()
        .min_w(0.0)
        .h(42.0)
        .px(6.0)
        .gap(9.0)
        .center_y()
        .radius(8.0)
        .focus_inset(p)
        .fill(if open { p.pressed } else { Color::TRANSPARENT })
        .hover(if open { p.pressed } else { p.hover })
        .press(p.pressed)
        .menu_button(ANCHOR, open_menu)
        .child(avatar)
        .child(words)
        // The name keeps its room while the update button is beside it.
        .children(update.is_none().then(|| icon(&ic::CHEVRON_DOWN, 16.0).color(p.icon_muted)));
    col()
        .key("sidebar-foot")
        .w_full()
        .mt(8.0)
        .pt(8.0)
        .border_sides([0.5, 0.0, 0.0, 0.0], p.border_muted)
        .gap(4.0)
        .children(crate::account::signed_out(s).then(|| sign_in(s, p)))
        .child(row().w_full().center_y().gap(4.0).child(button).children(update).child(usage_ring::view(s, p)))
}

/// What signing in is called: the free credit where there is some, so it is never promised in vain.
fn sign_in_label(s: &App) -> &'static str {
    if crate::account::gives_credit(s) { t!("rune.profile.freeCredits") } else { t!("rune.account.signInOrCreate") }
}

/// The way into an account, in sight until someone is signed in.
fn sign_in(s: &App, p: &Pal) -> El {
    let label = sign_in_label(s);
    row()
        .key("sidebar-sign-in")
        .role("button")
        .label(label)
        .w_full()
        .h(32.0)
        .px(10.0)
        .center()
        .radius(8.0)
        .focus_inset(p)
        .fill(p.bg_accent)
        .hover(p.bg_accent.mix(Color::BLACK, 0.12))
        .on_press(|s: &mut App, tx: &mut Tx| crate::account::open(s, tx))
        .child(text(label).font(NAME).color(Color::WHITE).truncate())
}

pub(super) fn open_menu(s: &mut App, tx: &mut Tx) {
    popup::open_drawn(s, menu(s), ANCHOR, tx, |s: &mut App, picked, tx| {
        if let Some(id) = picked {
            pick(s, id, tx);
        }
    });
}

fn menu(s: &App) -> Menu {
    let scheme = s.settings.scheme;
    let schemes = [
        (Scheme::System, "scheme:system", t!("theme.scheme.system")),
        (Scheme::Light, "scheme:light", t!("theme.scheme.light")),
        (Scheme::Dark, "scheme:dark", t!("theme.scheme.dark")),
    ];
    let schemes = Menu::new(t!("settings.general.row.colorScheme.title"))
        .items(schemes.map(|(value, id, title)| Item::new(id, title).checked(value == scheme)));
    let account = if account(s).is_some() {
        Item::new("account", t!("rune.profile.manage"))
    } else {
        Item::new("account", sign_in_label(s)).enabled(crate::account::listed(s))
    };
    Menu::new(t!("rune.profile.menu"))
        .above()
        .gap(6.0)
        .min_width(216.0)
        .rows_before_scroll(14.0)
        .item(Item::new("settings", t!("sidebar.settings")).icon(&ic::SETTINGS_GEAR).keycaps(crate::keymap::Bind::Settings.keycaps()))
        .submenu_icon("appearance", t!("settings.general.section.appearance"), Page::Appearance.icon(), schemes)
        .item(Item::new("language", t!("settings.general.row.language.title")).icon(Page::General.icon()))
        .item(Item::new("shortcuts", t!("settings.tab.shortcuts")).icon(Page::Shortcuts.icon()))
        .item(Item::new("usage", t!("command.usage.view")).icon(Page::Models.icon()))
        .separator()
        .item(account.icon(&ic::GLOBE))
        .items(usage_ring::team(s).map(|team| Item::new("team", t!("rune.profile.team.see", company = team.company)).icon(&ic::OUTLINE_EYE)))
        .item(Item::new("telegram", t!("rune.telegram.connect")).icon(Page::Telegram.icon()))
        .item(Item::new("setup", t!("rune.setup.title")).icon(&ic::CIRCLE_CHECK))
        .item(Item::new("connect", t!("command.provider.connect")).icon(Page::Providers.icon()))
        .item(Item::new("founders", t!("rune.founders.title")).icon(Page::Founders.icon()))
        .separator()
        .item(Item::new("help", t!("settings.helpFeedback")).icon(&ic::HELP))
        .item(Item::new("about", t!("settings.tab.about")).icon(Page::About.icon()))
}

fn pick(s: &mut App, id: &str, tx: &mut Tx) {
    match id {
        "settings" => {
            if !s.settings_open() {
                s.toggle_settings(tx);
            }
        }
        "scheme:system" => s.set_scheme(Scheme::System, tx),
        "scheme:light" => s.set_scheme(Scheme::Light, tx),
        "scheme:dark" => s.set_scheme(Scheme::Dark, tx),
        "language" => s.open_settings_page(Page::General, tx),
        "shortcuts" => s.open_settings_page(Page::Shortcuts, tx),
        "about" => s.open_settings_page(Page::About, tx),
        "usage" => {
            crate::plugin_host::run_command(s, "usage.view", tx);
        }
        "account" => crate::account::open(s, tx),
        "team" => {
            if let Some(url) = usage_ring::team(s).map(|team| team.url.to_string()) {
                crate::open_in::open_external(tx, &url);
            }
        }
        "telegram" => {
            s.open_settings_page(Page::Telegram, tx);
            crate::settings::pages::telegram::connect(s, tx);
        }
        "setup" => crate::setup::open(s, tx),
        "founders" => s.open_settings_page(Page::Founders, tx),
        "connect" => s.open_connect(None, false, tx),
        "help" => {
            crate::open_in::open_external(tx, "https://hittab.com/desktop-feedback");
        }
        _ => {}
    }
}
