//! Appearance's picker: System, Light and Dark as pictures, then light and dark themes to choose
//! from, each drawn as a small window in its own colours. The full list stays in the Theme row.

use hittab_i18n::t;
use hittab_ui::focus::FocusExt;
use hittab_ui::palette::Pal;
use hittab_ui::theme_swatch::{self, ThemeSwatch};
use hittab_ui::themes;
use rune::{Color, El, TextStyle, Tx, col, el, row, text};

use super::section;
use crate::host::SettingsHost;
use crate::types::Scheme;

/// The themes shown as pictures, all of them clearly different from one another.
const LIGHT: &[&str] = &["oc-2", "github", "solarized", "gruvbox", "catppuccin", "rosepine", "sakura", "everforest"];
const DARK: &[&str] = &["oc-2", "github", "dracula", "nord", "catppuccin", "tokyonight", "monokai", "gruvbox"];
const PER_ROW: usize = 4;
const GAP: f32 = 12.0;
const NAME: TextStyle = TextStyle::new(12.0, 480.0).lh(16.0);

pub fn view<H: SettingsHost + 'static>(s: &H, p: &Pal) -> El {
    let scheme = s.settings().scheme;
    let all = themes::all();
    let now = all.get(themes::index(&s.settings().theme)).map_or(themes::DEFAULT, |t| t.id.as_str());
    let modes = [Scheme::System, Scheme::Light, Scheme::Dark].map(|mode| {
        let (light, dark) = (theme_swatch::resolve(now, false, p), theme_swatch::resolve(now, true, p));
        let picture = match mode {
            Scheme::System => row().w_full().h(84.0).child(window(light, false)).child(window(dark, true)),
            Scheme::Light => row().w_full().h(84.0).child(window(light, false)),
            Scheme::Dark => row().w_full().h(84.0).child(window(dark, true)),
        };
        card(p, &format!("settings-mode-{}", mode.name()), mode.label(), scheme == mode, picture)
            .on_press(move |s: &mut H, tx: &mut Tx| s.set_scheme(mode, tx))
    });
    let gallery = |ids: &[&'static str], dark: bool| {
        let cards: Vec<El> = ids
            .iter()
            .map(|&id| {
                let name = all.iter().find(|t| t.id == id).map_or(id, |t| t.name.as_str());
                let picture = row().w_full().h(64.0).child(window(theme_swatch::resolve(id, dark, p), dark));
                let on = now == id && p.dark == dark;
                card(p, &format!("settings-theme-{}-{id}", if dark { "dark" } else { "light" }), name, on, picture).on_press(
                    move |s: &mut H, tx: &mut Tx| {
                        s.set_theme(id, tx);
                        s.set_scheme(if dark { Scheme::Dark } else { Scheme::Light }, tx);
                    },
                )
            })
            .collect();
        grid(cards)
    };
    col()
        .key("settings-theme-gallery")
        .w_full()
        .gap(28.0)
        .child(section(p, "settings-modes", Some(t!("settings.general.row.colorScheme.title")), row().w_full().gap(GAP).children(modes)))
        .child(section(p, "settings-light-themes", Some(t!("rune.settings.themes.light")), gallery(LIGHT, false)))
        .child(section(p, "settings-dark-themes", Some(t!("rune.settings.themes.dark")), gallery(DARK, true)))
}

fn grid(cards: Vec<El>) -> El {
    let mut rows = col().w_full().gap(GAP);
    let mut cards = cards.into_iter().peekable();
    while cards.peek().is_some() {
        rows = rows.child(row().w_full().gap(GAP).children(cards.by_ref().take(PER_ROW)));
    }
    rows
}

/// A picture over its name, ringed while it is the one in use.
fn card(p: &Pal, key: &str, name: &str, on: bool, picture: El) -> El {
    let ring = if on { p.accent } else { p.border };
    col()
        .key(key.to_owned())
        .role("radio")
        .label(name.to_owned())
        .checked(on)
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(7.0)
        .focus_default(p)
        .radius(10.0)
        // The clip is the picture's own, so its corners are cut and the ring round it stays whole.
        .child(col().w_full().padding(2.0).radius(10.0).border(if on { 2.0 } else { 1.0 }, ring).child(picture.clip_rounded(8.0)))
        .child(text(name.to_owned()).font(NAME).color(if on { p.text } else { p.muted }).truncate().align(rune::Align::Center).w_full())
}

/// The app in small: its sidebar, a chat's lines, and the composer.
fn window(c: ThemeSwatch, dark: bool) -> El {
    let ink = if dark { Color::WHITE } else { Color::BLACK };
    let line = |w: f32, color: Color| el().w(w).h(4.0).radius(2.0).fill(color);
    let sidebar = col()
        .w(26.0)
        .h_full()
        .px(6.0)
        .py(6.0)
        .gap(5.0)
        .fill(c.sidebar)
        .child(line(14.0, c.primary))
        .child(line(12.0, ink.alpha(0.2)))
        .child(line(14.0, ink.alpha(0.2)));
    let stage = col()
        .grow(1.0)
        .min_w(0.0)
        .h_full()
        .px(8.0)
        .py(8.0)
        .gap(6.0)
        .fill(c.stage)
        .child(line(30.0, ink.alpha(0.55)))
        .child(line(44.0, ink.alpha(0.22)))
        .child(line(20.0, c.accent))
        .child(el().grow(1.0))
        .child(el().w_full().h(11.0).radius(4.0).fill(c.surface));
    row().grow(1.0).flex_basis(0.0).min_w(0.0).h_full().child(sidebar).child(stage)
}
