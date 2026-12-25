//! Drawing of the commit window ([`super`]).

use hittab_i18n::t;
use hittab_ui::widgets::{DialogKind, DialogSize, Fit, button, dialog_card, dialog_window, sized_modal};
use rune::{Cx, El, TextStyle, Tx, col, icon, row, text};
use rune_kit::{ButtonVariant, TextInput};
use rune_theme_opencode::icons as ic;

use super::{PUBLISH, Project, State, Way, close, open, send, start_git, write};
use crate::App;
use crate::palette::{Pal, kit};

const TITLE: TextStyle = TextStyle::new(16.0, 600.0).lh(24.0);
const LABEL: TextStyle = TextStyle::new(13.0, 530.0).lh(20.0);
const BODY: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0);
/// How many changed files are named before the rest are counted.
const NAMED: usize = 4;

fn press(p: &Pal, key: &str, label: &str, variant: ButtonVariant, busy: bool, on: impl Fn(&mut App, &mut Tx) + 'static) -> El {
    button(label.to_owned(), variant).disabled(busy).on_press(on).build(&kit(p)).key(key.to_owned())
}

fn words(p: &Pal, body: impl Into<String>) -> El {
    text(body.into()).font(BODY).color(p.muted).wrap().w_full()
}

/// Opens the window, beside the chat's other tools.
pub(crate) fn header_button(p: &Pal) -> El {
    row()
        .key("publish-trigger")
        .role("button")
        .label(t!("rune.publish.title").to_owned())
        .has_popup(rune::HasPopup::Dialog)
        .help(t!("rune.publish.title").to_owned())
        .size(28.0, 28.0)
        .center()
        .radius(6.0)
        .hover(p.hover)
        .press(p.pressed)
        .on_press(open)
        .child(icon(&ic::BRANCH, 16.0).color(p.icon_muted))
}

/// The changed files, the message and the ways on.
fn form(s: &App, p: &Pal, project: &Project, busy: bool, writing: bool) -> (Vec<El>, Vec<El>) {
    let publish = s.kernel.slots.get(&PUBLISH);
    let k = &kit(p);
    let mut body = Vec::new();
    let branch = project.branch.clone().unwrap_or_default();
    if project.files.is_empty() {
        body.push(words(p, if project.ahead > 0 { t!("rune.publish.ahead", count = project.ahead, branch = branch) } else { t!("rune.publish.nothing").to_owned() }));
    } else {
        let mut names = project.files.iter().take(NAMED).cloned().collect::<Vec<_>>().join("\n");
        if project.files.len() > NAMED {
            names = format!("{names}\n{}", t!("rune.publish.more", count = project.files.len() - NAMED));
        }
        body.push(col().w_full().gap(4.0).child(text(t!("rune.publish.changed", count = project.files.len(), branch = branch)).font(LABEL).color(p.text).wrap()).child(words(p, names)));
        let field = TextInput::new(&publish.message)
            .large()
            .width(None)
            .placeholder(t!("rune.publish.message.hint"))
            .label(t!("rune.publish.message"))
            .selection_style(p.field_selection)
            .disabled(busy)
            .on_edit(|s: &mut App| &mut s.kernel.slots.get_mut(&PUBLISH).message)
            .on_submit(|s, tx| send(s, Way::Commit, tx))
            .build(k)
            .key("publish-message");
        let ai = press(p, "publish-write", if writing { t!("rune.publish.writing") } else { t!("rune.publish.write") }, ButtonVariant::GhostMuted, busy, write);
        body.push(col().w_full().gap(6.0).child(text(t!("rune.publish.message")).font(LABEL).color(p.text)).child(field).child(row().ml(-11.0).child(ai)));
    }
    let mut ways = Vec::new();
    let work = !project.files.is_empty();
    let connected = project.remote.is_some();
    if work {
        ways.push(press(p, "publish-commit", t!("rune.publish.commit"), if connected { ButtonVariant::Neutral } else { ButtonVariant::Contrast }, busy, |s, tx| send(s, Way::Commit, tx)));
    }
    if connected && (work || project.ahead > 0) {
        if project.pull {
            ways.push(press(p, "publish-pull", t!("rune.publish.pull"), ButtonVariant::Neutral, busy, |s, tx| send(s, Way::Pull, tx)));
        }
        ways.push(press(p, "publish-push", if work { t!("rune.publish.commitPush") } else { t!("rune.publish.push") }, ButtonVariant::Contrast, busy, |s, tx| send(s, Way::Push, tx)));
    }
    if work && !connected {
        body.push(words(p, t!("rune.publish.noRemote")));
    }
    (body, ways)
}

pub(crate) fn view(s: &App, p: &Pal, cx: &Cx<App>) -> Vec<El> {
    let publish = s.kernel.slots.get(&PUBLISH);
    let (mut body, ways) = match &publish.state {
        State::Closed => return Vec::new(),
        State::Reading => (vec![words(p, t!("common.loading"))], Vec::new()),
        State::NoGit => (vec![words(p, t!("rune.publish.noGit"))], vec![press(p, "publish-init", t!("rune.publish.init"), ButtonVariant::Contrast, false, start_git)]),
        State::Ready(project) => form(s, p, project, false, false),
        State::Writing(project) => form(s, p, project, true, true),
        State::Sending(project) => {
            let (mut body, ways) = form(s, p, project, true, false);
            body.push(words(p, t!("rune.publish.sending")));
            (body, ways)
        }
    };
    body.extend(publish.failed.as_ref().map(|why| text(why.clone()).key("publish-error").role("alert").font(BODY).color(p.danger).wrap().w_full()));
    let card = dialog_card(p, DialogKind::Form)
        .key("publish-card")
        .label(t!("rune.publish.title").to_owned())
        .clip_soft(0.0)
        .modal_tx(true, |s: &mut App, tx: &mut Tx| close(s, tx))
        .child(
            col().key("publish-body").w_full().min_w(0.0).padding(20.0).gap(16.0)
                .child(text(t!("rune.publish.title")).role("heading").level(2).font(TITLE).color(p.text).wrap().w_full())
                .children(body),
        )
        .child(
            row().key("publish-footer").w_full().px(20.0).pb(20.0).gap(8.0).flex_wrap().justify_end()
                .child(press(p, "publish-cancel", t!("common.cancel"), ButtonVariant::GhostMuted, false, close))
                .children(ways),
        );
    sized_modal("publish", p, DialogSize::Normal, Fit::Content, dialog_window(cx, s.effective_zoom()), card)
}
