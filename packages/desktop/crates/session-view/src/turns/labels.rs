//! A work group's one quiet line ("Created 2 files +119, ran 6 commands") and its counts.
//!
//! Everything moves on one `SLIDE` spring (Motion `{ visualDuration: 0.30, bounce: 0.0 }`): a count rolls in
//! place, a noun swaps only its ending, and a part joining the line uncovers behind a soft leading edge while
//! the parts after it glide aside as they are.

use hittab_ui::inline::InlineSwap;
use hittab_ui::roll::SLIDE;
use hittab_ui::virtual_key::{with_prefixed_key, with_stack_key_parts};
use rune::{Edge, Effect, El, Reveal, SpringPair, TextStyle, Transition, row, text};

use super::Step;
use super::label_settle::{LabelMotion, hash_activity, hash_used_label, label_motion};
use crate::TimelineHost;
use crate::activity::label::{Activity, Part};
use crate::palette::Pal;
use crate::style::UI;

/// Room kept after the words in the group's trigger: its gap, and the arrow with its margin.
const TRIGGER_CHEVRON_W: f32 = 22.0;
/// The space between two words that hold places of their own.
const SPACE: f32 = 4.0;
/// Before the lines that went in or out.
const LINES_GAP: f32 = 6.0;
/// The soft edge a joining part uncovers behind.
const FEATHER: f32 = 14.0;
/// The fade that ends a first part too wide for its column (`1.5 em` at 13 pt `UI`).
const OVERFLOW_FADE: f32 = 19.5;
/// Ends a line whose last parts didn't fit.
const MORE: &str = "\u{2026}";
const NUMBER: TextStyle = UI.features("\"tnum\"");

/// The count of what was done, and the words after it: "2", " files".
fn counted(part: &Part) -> (&str, &str) {
    part.what.split_at(part.what.find(|c: char| !c.is_ascii_digit()).unwrap_or(part.what.len()))
}

/// The width of `part` with the comma or dots after it.
fn part_width(part: &Part) -> f32 {
    let wide = |words: &str, font: TextStyle| if words.is_empty() { 0.0 } else { rune::text::measure(words, &[], font, None).0 };
    let (count, noun) = counted(part);
    let lines = [part.added(), part.removed()].into_iter().flatten().map(|w| LINES_GAP + wide(&w, NUMBER)).sum::<f32>();
    wide(&part.verb, UI) + SPACE + wide(count, NUMBER) + wide(noun, UI) + lines + wide(MORE, UI) + SPACE
}

/// How many of the parts fit before the arrow, and whether even the first alone is too wide. Reads the column's
/// width, which outlives the row, so a row just mounted needs no second pass.
fn fit<S: TimelineHost>(s: &S, session: &str, parts: &[Part], reserved: f32) -> (usize, bool) {
    let widths: Vec<f32> = parts.iter().map(part_width).collect();
    let around = TRIGGER_CHEVRON_W + reserved;
    let total = widths.iter().sum::<f32>() + around;
    if !crate::tools::column_below(s, session, total) {
        return (parts.len(), false);
    }
    let mut left = crate::tools::column_min(s, session, total) - around;
    let fits = widths
        .iter()
        .take_while(|w| {
            left -= **w;
            left >= 0.0
        })
        .count();
    (fits.max(1), fits == 0)
}

/// A count that rolls while its line is live, and is plain text once that rests, which redraws nothing.
/// `child_exit` keeps the wheel's digits from fading over the plain ones that take their place.
fn number(p: &Pal, group: &str, id: &str, digits: &str, count: usize, animate: bool) -> El {
    with_stack_key_parts(&["odo-", group, "-", id], |k| {
        if animate {
            return crate::odometer::odometer(k, digits.to_owned(), count as f64, UI, p.muted);
        }
        text(digits).key(k).font(NUMBER).color(p.muted).transition(Transition::none()).child_exit(Transition::none())
    })
}

/// The words after a count, whose shared stem holds still while its ending changes (`file` to `files`).
fn noun_words(p: &Pal, group: &str, id: &str, words: &str, animate: bool) -> El {
    with_stack_key_parts(&["noun-", group, "-", id], |k| {
        if animate {
            return InlineSwap::new(k, words, UI, p.muted).extend(true).build();
        }
        text(words).key(k).font(UI).color(p.muted).transition(Transition::none()).child_exit(Transition::none())
    })
}

/// "ran 6 commands", with `after` (a comma, or the dots that end a cut line). `joins`: it came to a line
/// already on screen.
fn render_part(p: &Pal, group: &str, part: &Part, after: &'static str, joins: bool, animate: bool) -> El {
    let (count, noun) = counted(part);
    let lines = |key: &'static str, words: Option<String>, ink| words.map(|w| text(w).key(key).pl(LINES_GAP).font(NUMBER).color(ink));
    let r = with_prefixed_key("part-", part.id, |k| row().key(k))
        .gap(0.0)
        .center_y()
        .children((!part.verb.is_empty()).then(|| text(part.verb.clone()).key("verb").pr(SPACE).font(UI).color(p.muted)))
        .children((!count.is_empty()).then(|| number(p, group, part.id, count, part.count, animate)))
        .children((!noun.is_empty()).then(|| noun_words(p, group, part.id, noun, animate)))
        .children(lines("added", part.added(), p.diff.add_text))
        .children(lines("removed", part.removed(), p.diff.del_text))
        .children((!after.is_empty()).then(|| text(after).key("after").pr(SPACE).font(UI).color(p.muted)));
    if !animate {
        return r;
    }
    let r = r.animate_layout().animated_changes().motion(SLIDE);
    if !joins {
        return r;
    }
    // Uncovers on the very spring that moves its neighbour aside, so neither a gap nor a dim hole opens between.
    let wipe = Effect { reveal: Some(Reveal { edge: Edge::Leading, feather: FEATHER }), ..Effect::IDENTITY };
    r.transition(
        Transition { insertion: wipe, ..Transition::identity() }.springs(SpringPair::new(SLIDE, rune::Spring::NONE)),
    )
}

/// The line's words (`context-tool-group-title[data-activity]`): moving while `animate`, and plain text that
/// redraws nothing once the turn has settled.
#[inline(never)]
fn build_activity_words(
    p: &Pal,
    key: &str,
    parts: &[Part],
    (shown, cut): (usize, bool),
    LabelMotion { animate, seen_before }: LabelMotion,
) -> El {
    let slides = |r: El| if animate { r.animate_layout().animated_changes().motion(SLIDE) } else { r };
    let mut track = slides(row().key("track").gap(0.0).center_y());
    for (i, part) in parts.iter().take(shown).enumerate() {
        let after = match i + 1 {
            n if n < shown => ",",
            n if n < parts.len() => MORE,
            _ => "",
        };
        track = track.child(render_part(p, key, part, after, seen_before, animate));
    }
    let words = row().key("words").h_full().center_y().shrink().min_w(0.0).child(track);
    slides(if cut { words.clip_fade_x_linear(0.0, OVERFLOW_FADE) } else { words })
}

pub(super) fn activity_words<S: TimelineHost>(
    s: &S,
    p: &Pal,
    session: &str,
    key: &str,
    a: &Activity,
    live: bool,
    failed: bool,
) -> El {
    let motion = label_motion(s, key, live, || hash_activity(a));
    let label = failed.then(|| crate::activity::script_notice::outcome_label(hittab_kit::model::Outcome::Error));
    let reserved = label.as_deref().map_or(0.0, |t| crate::activity::tag_width(t) + 6.0);
    let words = build_activity_words(p, key, &a.parts, fit(s, session, &a.parts, reserved), motion);
    match label {
        Some(t) => row().shrink().min_w(0.0).center_y().gap(6.0).child(words).child(crate::activity::tag(p, &t, true)),
        None => words,
    }
}

/// The label of a group with no calls and no work that runs on (`usedLabel`):
/// `ui.messagePart.context.notice` ("{count} Notice(s)") over folded notices,
/// `ui.messagePart.tools.used` ("Used {count} {title}") over its thoughts, or "Updates" for
/// commentary alone.
#[derive(Debug, PartialEq)]
pub struct Label {
    pub count: Option<usize>,
    pub title: Box<str>,
    /// The words before the count, between it and the title, and after the title.
    pub before: Box<str>,
    pub between: Box<str>,
    pub after: Box<str>,
    /// The whole label, as its button names it.
    pub text: Box<str>,
}

#[cfg(target_pointer_width = "64")]
const _: () = assert!(std::mem::size_of::<Label>() <= 96);

impl Label {
    pub fn text(&self) -> String {
        self.text.to_string()
    }

    /// `ui.messagePart.tools.used` for `count` and `title`, cut where its count and title stand.
    fn used(count: usize, title: String) -> Label {
        let text = hittab_i18n::plural!("ui.messagePart.tools.used", count, tools = title);
        let at = text.find(&title).unwrap_or(text.len());
        let before = text[..at].trim();
        let after: Box<str> = text.get(at + title.len()..).unwrap_or("").trim().into();
        let digits = count.to_string();
        match before.find(&digits) {
            Some(n) => Label {
                count: Some(count),
                before: before[..n].trim().into(),
                between: before[n + digits.len()..].trim().into(),
                after,
                title: title.into_boxed_str(),
                text: text.into_boxed_str(),
            },
            None => Label {
                count: None,
                before: before.into(),
                between: Box::default(),
                after,
                title: title.into_boxed_str(),
                text: text.into_boxed_str(),
            },
        }
    }

    /// A plural string containing `{{count}}` (`ui.messagePart.context.notice`), split at `count`.
    fn counted(count: usize, text: String) -> Label {
        let digits = count.to_string();
        match text.find(&digits) {
            Some(n) => Label {
                count: Some(count),
                before: text[..n].trim().into(),
                between: Box::default(),
                title: text[n + digits.len()..].trim().into(),
                after: Box::default(),
                text: text.into_boxed_str(),
            },
            None => Label {
                count: None,
                title: Box::default(),
                before: text.as_str().into(),
                between: Box::default(),
                after: Box::default(),
                text: text.into_boxed_str(),
            },
        }
    }
}

/// Fallback when there is no activity or single notice heading. Unlike official's
/// `usedLabel` (`packages/session-ui/src/timeline-next/tools/activity-label.ts:170-197`), folded
/// notices take precedence over folded thoughts so silent wakes read as `N Notices`. Thoughts one
/// after another count as one, as they show (`activity-label.ts:23-25`).
pub fn label(steps: &[Step]) -> Label {
    let notices = steps
        .iter()
        .filter(|s| matches!(s, Step::Notice(_)))
        .count();
    if notices > 0 {
        return Label::counted(
            notices,
            hittab_i18n::plural!("ui.messagePart.context.notice", notices),
        );
    }
    let is_thought = |s: &Step| matches!(s, Step::Thought { .. });
    let thoughts = steps
        .iter()
        .enumerate()
        .filter(|(i, s)| is_thought(s) && !(*i > 0 && is_thought(&steps[i - 1])))
        .count();
    if thoughts > 0 {
        return Label::used(
            thoughts,
            hittab_i18n::plural!("ui.messagePart.context.thought", thoughts),
        );
    }
    let updates = hittab_i18n::t!("ui.messagePart.context.updates");
    Label {
        count: None,
        title: Box::default(),
        before: updates.into(),
        between: Box::default(),
        after: Box::default(),
        text: updates.into(),
    }
}

#[inline(never)]
fn build_used_words(p: &Pal, key: &str, l: &Label, animate: bool) -> El {
    let words = |key: &'static str, words: &str| {
        (!words.is_empty()).then(|| text(words).key(key).font(UI).color(p.muted))
    };
    row()
        .key("words")
        .gap(4.0)
        .center_y()
        .shrink()
        .min_w(0.0)
        .children(words("used", &l.before))
        .children(l.count.map(|n| number(p, key, "count", &n.to_string(), n, animate)))
        .children(words("between", &l.between))
        .children((!l.title.is_empty()).then(|| {
            text(l.title.to_string())
                .key("title")
                .font(UI)
                .color(p.muted)
                .shrink()
                .min_w(0.0)
                .truncate_fade()
        }))
        .children(words("after", &l.after))
}

/// "Used 2 Thoughts", "1 Notice", or "Updates" (`UsedTitle`).
pub(super) fn used_words<S: TimelineHost>(s: &S, p: &Pal, key: &str, l: &Label, live: bool) -> El {
    let animate = label_motion(s, key, live, || hash_used_label(l)).animate;
    build_used_words(p, key, l, animate)
}
