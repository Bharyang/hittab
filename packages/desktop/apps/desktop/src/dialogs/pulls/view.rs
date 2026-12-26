//! Drawing of the pull request window ([`super`]).

use hittab_i18n::t;
use hittab_ui::focus::FocusExt as _;
use hittab_ui::widgets::{DialogKind, DialogSize, Fit, button, dialog_card, dialog_window, sized_modal};
use rune::{Color, Cx, El, TextStyle, Tx, col, row, text};
use rune_kit::{ButtonVariant, TextInput};

use super::{Access, Check, Comment, File, List, Open, PULLS, Pull, Reply, Standing, State, Step, Way, close, confirm, fix, fold, list, merge, reply, show, sign_in};
use crate::App;
use crate::palette::{Pal, kit};

const TITLE: TextStyle = TextStyle::new(16.0, 600.0).lh(24.0);
const LABEL: TextStyle = TextStyle::new(13.0, 530.0).lh(20.0);
const BODY: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0);
const CODE: TextStyle = TextStyle::new(12.0, 440.0).mono().lh(18.0);
/// The tallest the content grows before it scrolls.
const TALLEST: f32 = 460.0;
/// The most of a description, and of one file's changes, that is drawn. GitHub has the rest.
const DESCRIPTION: usize = 4_000;
const LINES: usize = 300;

/// Two branches, one bending into the other.
pub(crate) static ICON: rune::Icon = rune::Icon {
    name: "pull-request-16",
    view: 16.0,
    body: r#"<circle cx="4.5" cy="4" r="1.5" stroke="currentColor"/><circle cx="4.5" cy="12" r="1.5" stroke="currentColor"/><circle cx="11.5" cy="12" r="1.5" stroke="currentColor"/><path d="M4.5 5.5V10.5M11.5 10.5V6C11.5 4.9 10.6 4 9.5 4H7.5M9 2.5L7.5 4L9 5.5" stroke-linecap="round" stroke-linejoin="round" stroke="currentColor"/>"#,
};

fn press(p: &Pal, key: impl Into<String>, label: &str, variant: ButtonVariant, busy: bool, on: impl Fn(&mut App, &mut Tx) + 'static) -> El {
    button(label.to_owned(), variant).disabled(busy).on_press(on).build(&kit(p)).key(key.into())
}

fn words(p: &Pal, body: impl Into<String>) -> El {
    text(body.into()).font(BODY).color(p.muted).wrap().w_full()
}

fn heading(p: &Pal, label: impl Into<String>) -> El {
    text(label.into()).role("heading").level(3).font(LABEL).color(p.text).wrap().w_full()
}

/// How checks stand, in a word and its colour.
fn standing(p: &Pal, state: Standing) -> Option<(&'static str, Color)> {
    match state {
        Standing::None => None,
        Standing::Running => Some((t!("rune.pulls.checks.running"), p.warning)),
        Standing::Passed => Some((t!("rune.pulls.checks.passed"), p.success)),
        Standing::Failed => Some((t!("rune.pulls.checks.failed"), p.danger)),
        Standing::Skipped => Some((t!("rune.pulls.checks.skipped"), p.muted)),
    }
}

fn verdict(p: &Pal, review: &str) -> Option<(&'static str, Color)> {
    match review {
        "approved" => Some((t!("rune.pulls.review.approved"), p.success)),
        "changes" => Some((t!("rune.pulls.review.changes"), p.warning)),
        "waiting" => Some((t!("rune.pulls.review.waiting"), p.muted)),
        _ => None,
    }
}

fn note(said: Option<(&'static str, Color)>) -> Option<El> {
    said.map(|(word, ink)| text(word).font(BODY).color(ink))
}

/// The number, who made it and where it goes, with how it stands.
fn about(p: &Pal, pull: &Pull) -> El {
    row()
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .flex_wrap()
        .child(text(t!("rune.pulls.about", number = pull.number, author = pull.author, branch = pull.branch, base = pull.base)).font(BODY).color(p.muted).wrap())
        .children((pull.state == "draft").then(|| text(t!("rune.pulls.draft")).font(BODY).color(p.muted)))
        .children(note(standing(p, pull.checks)))
        .children(note(verdict(p, &pull.review)))
}

fn line(p: &Pal, pull: &Pull) -> El {
    let number = pull.number;
    col()
        .key(format!("pulls-{number}"))
        .role("button")
        .label(pull.title.clone())
        .w_full()
        .min_w(0.0)
        .px(12.0)
        .py(8.0)
        .radius(8.0)
        .focus_inset(p)
        .hover(p.hover)
        .press(p.pressed)
        .on_press(move |s: &mut App, tx: &mut Tx| show(s, number, tx))
        .child(text(pull.title.clone()).font(LABEL).color(p.text).wrap().w_full())
        .child(about(p, pull))
}

fn all(p: &Pal, found: &List) -> (Vec<El>, Vec<El>) {
    match found.access {
        Access::Unsupported => (vec![words(p, t!("rune.pulls.unsupported"))], Vec::new()),
        Access::SignIn => (
            vec![words(p, t!("rune.pulls.signIn.body", repository = found.repository))],
            vec![press(p, "pulls-sign-in", t!("rune.pulls.signIn"), ButtonVariant::Contrast, false, sign_in)],
        ),
        Access::Ready if found.items.is_empty() => (vec![words(p, t!("rune.pulls.none", repository = found.repository))], vec![again(p)]),
        Access::Ready => (
            vec![
                words(p, found.repository.clone()),
                col().key("pulls-list").w_full().min_w(0.0).max_h(TALLEST).scroll(rune::ScrollSpec::default()).children(found.items.iter().map(|pull| line(p, pull))),
            ],
            vec![again(p)],
        ),
    }
}

fn again(p: &Pal) -> El {
    press(p, "pulls-again", t!("rune.pulls.again"), ButtonVariant::Neutral, false, list)
}

fn check(p: &Pal, at: usize, check: &Check) -> El {
    let page = check.url.clone();
    row()
        .key(format!("pulls-check-{at}"))
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .center_y()
        .child(text(check.name.clone()).font(BODY).color(p.text).truncate().grow(1.0).shrink().min_w(0.0))
        .children(note(standing(p, check.state)))
        .children(page.map(|page| press(p, format!("pulls-check-open-{at}"), t!("rune.pulls.checks.open"), ButtonVariant::GhostMuted, false, move |_, tx| { crate::open_in::open_external(tx, &page); })))
}

fn comment(p: &Pal, at: usize, said: &Comment) -> El {
    let place = said.file.as_ref().map(|file| said.line.map_or_else(|| file.clone(), |line| format!("{file}:{line}")));
    col()
        .key(format!("pulls-comment-{at}"))
        .w_full()
        .min_w(0.0)
        .child(
            row().w_full().min_w(0.0).gap(12.0).flex_wrap()
                .child(text(said.author.clone()).font(LABEL).color(p.text))
                .children(place.map(|place| text(place).font(BODY).color(p.muted).wrap()))
                .children(note(said.verdict.as_deref().and_then(|v| verdict(p, v)))),
        )
        .children((!said.body.trim().is_empty()).then(|| words(p, said.body.trim())))
}

/// One changed file, its lines below it once unfolded.
fn file(p: &Pal, at: usize, changed: &File, unfolded: bool) -> El {
    let head = row()
        .key(format!("pulls-file-{at}"))
        .role("button")
        .label(changed.file.clone())
        .expanded(unfolded)
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .px(8.0)
        .py(4.0)
        .center_y()
        .radius(6.0)
        .focus_inset(p)
        .hover(p.hover)
        .press(p.pressed)
        .on_press(move |s: &mut App, tx: &mut Tx| fold(s, at, tx))
        .child(text(changed.file.clone()).font(BODY).color(p.text).truncate().grow(1.0).shrink().min_w(0.0))
        .child(text(format!("+{}", changed.additions)).font(BODY).color(p.diff.add_text))
        .child(text(format!("-{}", changed.deletions)).font(BODY).color(p.diff.del_text));
    let mut whole = col().w_full().min_w(0.0).child(head);
    if unfolded {
        let lines = changed.patch.as_deref().unwrap_or_default();
        whole = whole.child(col().key(format!("pulls-patch-{at}")).w_full().min_w(0.0).py(4.0).children(lines.lines().take(LINES).map(|line| patch(p, line))));
        if changed.patch.is_none() || lines.lines().nth(LINES).is_some() {
            whole = whole.child(words(p, t!("rune.pulls.files.rest")).px(8.0));
        }
    }
    whole
}

fn patch(p: &Pal, line: &str) -> El {
    let (fill, ink) = match line.as_bytes().first() {
        Some(b'+') => (p.diff.add_line, p.text),
        Some(b'-') => (p.diff.del_line, p.text),
        Some(b'@') => (Color::TRANSPARENT, p.faint),
        _ => (Color::TRANSPARENT, p.muted),
    };
    row().w_full().min_w(0.0).px(8.0).fill(fill).child(text(if line.is_empty() { " ".to_owned() } else { line.to_owned() }).font(CODE).color(ink).wrap().w_full())
}

/// The description without the hidden notes of a template.
fn description(body: &str) -> String {
    let mut shown = String::new();
    let mut rest = body;
    while let Some((before, hidden)) = rest.split_once("<!--") {
        shown.push_str(before);
        rest = hidden.split_once("-->").map_or("", |(_, after)| after);
    }
    shown.push_str(rest);
    shown.trim().chars().take(DESCRIPTION).collect()
}

fn answer(s: &App, p: &Pal, open: &Open, busy: bool) -> El {
    let pulls = s.kernel.slots.get(&PULLS);
    let field = TextInput::new(&pulls.reply)
        .large()
        .width(None)
        .placeholder(t!("rune.pulls.reply.hint"))
        .label(t!("rune.pulls.reply"))
        .selection_style(p.field_selection)
        .disabled(busy)
        .on_edit(|s: &mut App| &mut s.kernel.slots.get_mut(&PULLS).reply)
        .on_submit(|s, tx| reply(s, Reply::Comment, tx))
        .build(&kit(p))
        .key("pulls-reply");
    let mut ways = row().w_full().gap(8.0).flex_wrap().child(press(p, "pulls-comment", t!("rune.pulls.comment"), ButtonVariant::Neutral, busy, |s, tx| reply(s, Reply::Comment, tx)));
    if !open.detail.mine && matches!(open.detail.pull.state.as_str(), "open" | "draft") {
        ways = ways
            .child(press(p, "pulls-approve", t!("rune.pulls.approve"), ButtonVariant::Neutral, busy, |s, tx| reply(s, Reply::Approve, tx)))
            .child(press(p, "pulls-changes", t!("rune.pulls.changes"), ButtonVariant::Neutral, busy, |s, tx| reply(s, Reply::Changes, tx)));
    }
    col().w_full().gap(8.0).child(field).child(ways)
}

/// Why the request can't be merged, in words.
fn obstacle(why: &str) -> Option<&'static str> {
    match why {
        "draft" => Some(t!("rune.pulls.blocked.draft")),
        "conflicts" => Some(t!("rune.pulls.blocked.conflicts")),
        "behind" => Some(t!("rune.pulls.blocked.behind")),
        "rules" => Some(t!("rune.pulls.blocked.rules")),
        "access" => Some(t!("rune.pulls.blocked.access")),
        _ => None,
    }
}

fn way(way: Way) -> &'static str {
    match way {
        Way::Merge => t!("rune.pulls.way.merge"),
        Way::Squash => t!("rune.pulls.way.squash"),
        Way::Rebase => t!("rune.pulls.way.rebase"),
    }
}

fn one(s: &App, p: &Pal, open: &Open) -> (Vec<El>, Vec<El>) {
    let detail = &open.detail;
    let busy = open.step == Step::Sending;
    let shown = description(&detail.body);
    let mut inside = vec![about(p, &detail.pull)];
    if !shown.is_empty() {
        inside.push(words(p, shown));
    }
    if !detail.checks.is_empty() {
        inside.push(col().w_full().min_w(0.0).gap(4.0).child(heading(p, t!("rune.pulls.checks"))).children(detail.checks.iter().enumerate().map(|(at, c)| check(p, at, c))));
    }
    if !detail.comments.is_empty() {
        inside.push(col().w_full().min_w(0.0).gap(8.0).child(heading(p, t!("rune.pulls.comments"))).children(detail.comments.iter().enumerate().map(|(at, c)| comment(p, at, c))));
    }
    let mut files = col().w_full().min_w(0.0).gap(2.0).child(heading(p, t!("rune.pulls.files", count = detail.changed)));
    files = files.children(detail.files.iter().enumerate().map(|(at, f)| file(p, at, f, open.unfolded.contains(&at))));
    if detail.changed > detail.files.len() {
        files = files.child(words(p, t!("rune.pulls.files.rest")));
    }
    inside.push(files);
    inside.push(answer(s, p, open, busy));

    let mut body = vec![col().key("pulls-detail").w_full().min_w(0.0).gap(16.0).max_h(TALLEST).scroll(rune::ScrollSpec::default()).children(inside)];
    body.extend(open.failed.as_ref().map(|why| text(why.clone()).key("pulls-error").role("alert").font(BODY).color(p.danger).wrap().w_full()));
    if open.step == Step::Confirming {
        body.push(text(t!("rune.pulls.merge.ask", number = detail.pull.number, base = detail.pull.base)).key("pulls-ask").role("alert").font(LABEL).color(p.text).wrap().w_full());
        let mut ways = vec![press(p, "pulls-merge-no", t!("common.cancel"), ButtonVariant::GhostMuted, false, |s, tx| confirm(s, false, tx))];
        ways.extend(detail.ways.iter().enumerate().rev().map(|(at, w)| {
            let w = *w;
            press(p, format!("pulls-merge-{}", w.id()), way(w), if at == 0 { ButtonVariant::Contrast } else { ButtonVariant::Neutral }, false, move |s, tx| merge(s, w, tx))
        }));
        return (body, ways);
    }
    body.extend(detail.blocked.as_deref().and_then(obstacle).map(|why| words(p, why)));
    let page = detail.pull.url.clone();
    let mut ways = vec![
        press(p, "pulls-back", t!("rune.pulls.back"), ButtonVariant::GhostMuted, busy, list),
        press(p, "pulls-page", t!("rune.pulls.page"), ButtonVariant::Neutral, false, move |_, tx| { crate::open_in::open_external(tx, &page); }),
    ];
    if fix::wanted(detail) {
        ways.push(press(p, "pulls-fix", t!("rune.pulls.fix"), ButtonVariant::Neutral, busy, fix::start));
    }
    if detail.blocked.is_none() && !detail.ways.is_empty() {
        ways.push(press(p, "pulls-merge", t!("rune.pulls.merge"), ButtonVariant::Contrast, busy, |s, tx| confirm(s, true, tx)));
    }
    (body, ways)
}

pub(crate) fn view(s: &App, p: &Pal, cx: &Cx<App>) -> Vec<El> {
    let state = &s.kernel.slots.get(&PULLS).state;
    let (body, ways) = match state {
        State::Closed => return Vec::new(),
        State::Reading => (vec![words(p, t!("common.loading"))], Vec::new()),
        State::SigningIn => (vec![words(p, t!("rune.pulls.signingIn"))], Vec::new()),
        State::List(found) => all(p, found),
        State::Open(open) => one(s, p, open),
        State::Failed { why, number } => {
            let number = *number;
            let retry = move |s: &mut App, tx: &mut Tx| match number {
                Some(number) => show(s, number, tx),
                None => list(s, tx),
            };
            (
                vec![text(why.clone()).key("pulls-error").role("alert").font(BODY).color(p.danger).wrap().w_full()],
                vec![press(p, "pulls-retry", t!("rune.pulls.retry"), ButtonVariant::Contrast, false, retry)],
            )
        }
    };
    let title = match state {
        State::Open(open) => open.detail.pull.title.clone(),
        _ => t!("rune.pulls.title").to_owned(),
    };
    let card = dialog_card(p, DialogKind::Form)
        .key("pulls-card")
        .label(t!("rune.pulls.title").to_owned())
        .clip_soft(0.0)
        .modal_tx(true, |s: &mut App, tx: &mut Tx| close(s, tx))
        .child(
            col().key("pulls-body").w_full().min_w(0.0).padding(20.0).gap(12.0)
                .child(text(title).role("heading").level(2).font(TITLE).color(p.text).wrap().w_full())
                .children(body),
        )
        .child(
            row().key("pulls-footer").w_full().px(20.0).pb(20.0).gap(8.0).flex_wrap().justify_end()
                .child(press(p, "pulls-close", t!("common.close"), ButtonVariant::GhostMuted, false, close))
                .children(ways),
        );
    sized_modal("pulls", p, DialogSize::Large, Fit::Content, dialog_window(cx, s.effective_zoom()), card)
}
