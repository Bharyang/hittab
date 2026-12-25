//! Drawing of the Run window ([`super`]).

use hittab_i18n::t;
use hittab_ui::widgets::{DialogKind, DialogSize, Fit, button, dialog_card, dialog_window, sized_modal};
use rune::{Cx, El, TextStyle, Tx, col, icon, row, text};
use rune_kit::ButtonVariant;

use super::{RUN, State, Task, close, open, start};
use crate::App;
use crate::palette::{Pal, kit};

const TITLE: TextStyle = TextStyle::new(16.0, 600.0).lh(24.0);
const LABEL: TextStyle = TextStyle::new(13.0, 530.0).lh(20.0);
const BODY: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0);
/// The tallest the list grows before it scrolls.
const TALLEST: f32 = 360.0;

/// A triangle pointing right.
static PLAY: rune::Icon = rune::Icon {
    name: "run-play-16",
    view: 16.0,
    body: r#"<path d="M5 3.5V12.5L12.5 8L5 3.5Z" fill="none" stroke="currentColor" stroke-linejoin="round"/>"#,
};

/// Opens the window, beside the chat's other tools.
pub(crate) fn header_button(p: &Pal) -> El {
    row()
        .key("run-trigger")
        .role("button")
        .label(t!("rune.run.title").to_owned())
        .has_popup(rune::HasPopup::Dialog)
        .help(t!("rune.run.title").to_owned())
        .size(28.0, 28.0)
        .center()
        .radius(6.0)
        .hover(p.hover)
        .press(p.pressed)
        .on_press(open)
        .child(icon(&PLAY, 16.0).color(p.icon_muted))
}

fn words(p: &Pal, body: impl Into<String>) -> El {
    text(body.into()).font(BODY).color(p.muted).wrap().w_full()
}

fn line(p: &Pal, at: usize, task: &Task) -> El {
    let chosen = task.clone();
    row()
        .key(format!("run-{at}"))
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .py(8.0)
        .center_y()
        .child(
            col().grow(1.0).shrink().min_w(0.0)
                .child(text(task.name.clone()).font(LABEL).color(p.text).truncate())
                .child(text(task.detail.clone()).font(BODY).color(p.muted).truncate()),
        )
        .child(
            button(t!("rune.run.start").to_owned(), if at == 0 { ButtonVariant::Contrast } else { ButtonVariant::Neutral })
                .on_press(move |s: &mut App, tx: &mut Tx| start(s, &chosen, tx))
                .build(&kit(p))
                .key(format!("run-start-{at}")),
        )
}

pub(crate) fn view(s: &App, p: &Pal, cx: &Cx<App>) -> Vec<El> {
    let body = match &s.kernel.slots.get(&RUN).state {
        State::Closed => return Vec::new(),
        State::Reading => words(p, t!("common.loading")),
        State::Failed(why) => text(why.clone()).key("run-error").role("alert").font(BODY).color(p.danger).wrap().w_full(),
        State::Ready(tasks) if tasks.is_empty() => words(p, t!("rune.run.none")),
        State::Ready(tasks) => col().key("run-list").w_full().min_w(0.0).max_h(TALLEST).scroll(rune::ScrollSpec::default()).children(tasks.iter().enumerate().map(|(at, task)| line(p, at, task))),
    };
    let card = dialog_card(p, DialogKind::Form)
        .key("run-card")
        .label(t!("rune.run.title").to_owned())
        .clip_soft(0.0)
        .modal_tx(true, |s: &mut App, tx: &mut Tx| close(s, tx))
        .child(
            col().key("run-body").w_full().min_w(0.0).padding(20.0).gap(12.0)
                .child(text(t!("rune.run.title")).role("heading").level(2).font(TITLE).color(p.text).wrap().w_full())
                .child(body),
        )
        .child(
            row().key("run-footer").w_full().px(20.0).pb(20.0).justify_end()
                .child(button(t!("common.close").to_owned(), ButtonVariant::GhostMuted).on_press(close).build(&kit(p)).key("run-close")),
        );
    sized_modal("run", p, DialogSize::Normal, Fit::Content, dialog_window(cx, s.effective_zoom()), card)
}
