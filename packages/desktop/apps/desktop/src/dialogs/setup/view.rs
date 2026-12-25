//! Drawing of the setup window ([`super`]).

use hittab_i18n::t;
use hittab_ui::widgets::{DialogKind, DialogSize, Fit, button, dialog_card, dialog_window, sized_modal};
use rune::{Cx, El, TextStyle, Tx, col, el, icon, row, spacer, text};
use rune_kit::ButtonVariant;
use rune_theme_opencode::icons as ic;

use super::{Local, SETUP, close, runs_here, use_local};
use crate::App;
use crate::palette::{Pal, kit};

const TITLE: TextStyle = TextStyle::new(20.0, 600.0).lh(28.0);
const NAME: TextStyle = TextStyle::new(14.0, 560.0).lh(20.0);
const BODY: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0);

/// What is downloaded unless the person asks for the better one, and that one.
const SMALL: &str = "qwen3.5:4b";
const BIGGER: &str = "qwen3.5:9b";

fn press(p: &Pal, key: &str, label: &str, variant: ButtonVariant, on: impl Fn(&mut App, &mut Tx) + 'static) -> El {
    button(label.to_owned(), variant).on_press(on).build(&kit(p)).key(key.to_owned())
}

/// One place AI can come from: its number, or a tick once it is set up, what it is, and its button.
fn choice(s: &App, p: &Pal, number: u8, name: &str, detail: String, done: bool, action: Option<El>, below: Option<El>) -> El {
    let mark = el().size(24.0, 24.0).radius(12.0).center();
    let mark = if done {
        mark.fill(p.success).child(icon(&ic::CHECK, 14.0).color(p.bg_base))
    } else {
        mark.fill(kit(p).c.surface_base).child(text(number.to_string()).font(TextStyle::new(12.0, 600.0).lh(16.0)).color(p.text))
    };
    // A narrow window has no room beside the words.
    let (beside, under) = if s.narrow() { (None, action) } else { (action, None) };
    row()
        .key(format!("setup-{number}"))
        .w_full()
        .gap(12.0)
        .py(14.0)
        .child(mark)
        .child(
            col()
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .gap(2.0)
                .child(text(name.to_owned()).font(NAME).color(p.text).wrap())
                .child(text(detail).font(BODY).color(p.muted).wrap())
                .children(below)
                .children(under.map(|action| row().pt(6.0).child(action))),
        )
        .children(beside)
}

/// A download's bar.
fn bar(p: &Pal, done: u64, total: u64) -> El {
    let part = if total == 0 { 0.0 } else { (done as f64 / total as f64).clamp(0.0, 1.0) };
    row()
        .key("setup-progress")
        .role("progressbar")
        .label(t!("rune.setup.local.name").to_owned())
        .range_value((part * 100.0).round(), 0.0, 100.0)
        .w_full()
        .h(6.0)
        .mt(8.0)
        .radius(3.0)
        .clip_rounded(3.0)
        .fill(kit(p).c.surface_base)
        .child(el().h_full().w_frac(part as f32).fill(p.bg_accent))
}

fn local(s: &App, p: &Pal, number: u8) -> El {
    let name = t!("rune.setup.local.name");
    let start = |label: &str| press(p, "setup-local", label, ButtonVariant::Neutral, |s, tx| use_local(s, SMALL, tx));
    let gigabytes = |bytes: u64| format!("{:.1}", bytes as f64 / 1e9);
    match &s.kernel.slots.get(&SETUP).local {
        Local::Unknown | Local::Off => {
            let better = press(p, "setup-local-better", t!("rune.setup.local.better"), ButtonVariant::GhostMuted, |s, tx| use_local(s, BIGGER, tx));
            choice(s, p, number, name, t!("rune.setup.local.body").to_owned(), false, Some(start(t!("rune.setup.local.start"))), Some(row().ml(-11.0).child(better)))
        }
        Local::Installing => choice(s, p, number, name, t!("rune.setup.local.installing").to_owned(), false, None, None),
        Local::ByHand => choice(s, p, number, name, t!("rune.setup.local.byHand").to_owned(), false, None, None),
        Local::Starting => choice(s, p, number, name, t!("rune.setup.local.starting").to_owned(), false, None, None),
        Local::Downloading { done, total } => {
            let detail = if *total == 0 {
                t!("rune.setup.local.starting").to_owned()
            } else {
                t!("rune.setup.local.downloading", done = gigabytes(*done), total = gigabytes(*total))
            };
            choice(s, p, number, name, detail, false, None, Some(bar(p, *done, *total)))
        }
        Local::Ready { model } => choice(s, p, number, name, t!("rune.setup.local.ready", model = model), true, None, None),
        Local::Failed(why) => choice(s, p, number, name, t!("rune.setup.local.failed", why = why), false, Some(start(t!("rune.setup.tryAgain"))), None),
    }
}

pub(crate) fn view(s: &App, p: &Pal, cx: &Cx<App>) -> Vec<El> {
    let account = crate::account::email(s);
    let own = crate::account::own_ai(s);
    let here = runs_here(s);
    let ready = account.is_some() || !own.is_empty() || (here && matches!(s.kernel.slots.get(&SETUP).local, Local::Ready { .. }));
    let sign_in = account.is_none().then(|| press(p, "setup-account", t!("rune.setup.account.start"), if ready { ButtonVariant::Neutral } else { ButtonVariant::Contrast }, crate::account::use_browser));
    let mut choices = vec![
        choice(
            s,
            p,
            1,
            t!("rune.profile.account"),
            account.as_ref().map_or_else(|| t!("rune.setup.account.body").to_owned(), |email| t!("rune.setup.account.done", email = email)),
            account.is_some(),
            sign_in,
            None,
        ),
        choice(
            s,
            p,
            2,
            t!("rune.setup.own.name"),
            if own.is_empty() { t!("rune.setup.own.body").to_owned() } else { t!("rune.setup.own.done", names = own.join(", ")) },
            !own.is_empty(),
            Some(press(p, "setup-own", if own.is_empty() { t!("rune.setup.own.start") } else { t!("rune.setup.own.more") }, ButtonVariant::Neutral, |s, tx| s.open_connect(None, false, tx))),
            None,
        ),
    ];
    if here {
        choices.push(local(s, p, 3));
    }
    let last = choices.len() - 1;
    let list = choices.into_iter().enumerate().fold(col().key("setup-choices").w_full().min_w(0.0), |list, (at, el)| {
        list.child(el).children((at < last).then(|| rune::hairline(p.border).w_full()))
    });
    let (label, variant) = if ready { (t!("rune.setup.done"), ButtonVariant::Contrast) } else { (t!("rune.setup.later"), ButtonVariant::GhostMuted) };
    let card = dialog_card(p, DialogKind::Form)
        .key("setup-card")
        .label(t!("rune.setup.title").to_owned())
        .clip_soft(0.0)
        .modal_tx(true, |s: &mut App, tx: &mut Tx| close(s, tx))
        .child(
            col().key("setup-body").w_full().min_w(0.0).padding(24.0).gap(8.0)
                .child(text(t!("rune.setup.title")).role("heading").level(2).font(TITLE).color(p.text).wrap().w_full())
                .child(text(t!("rune.setup.body")).font(BODY).color(p.muted).wrap().w_full())
                .child(list)
                .children(here.then(|| text(t!("rune.setup.included")).font(BODY).color(p.muted).wrap().w_full())),
        )
        .child(row().key("setup-footer").w_full().px(24.0).pb(24.0).child(spacer()).child(press(p, "setup-close", label, variant, close)));
    sized_modal("setup", p, DialogSize::Large, Fit::Content, dialog_window(cx, s.effective_zoom()), card)
}
