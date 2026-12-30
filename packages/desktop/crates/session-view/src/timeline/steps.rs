//! The step list in the chat: what the agent says it is about to do, then a row for each step,
//! with a tick once it is done, a turning ring while the agent is on it and a dashed circle while
//! it waits. It stands over the status line for as long as the run works, and closes into one line
//! under the reply once the run ends. The steps are the agent's own (`todowrite`), so they change
//! as it moves on.

use std::cell::RefCell;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::ops::Range;
use std::rc::Rc;

use hittab_i18n::{plural, t};
use hittab_kit::model::{Message, NoticeKind, Todo, TodoStatus, ToolPart, Transcript, latest_plan_tool, plan_intro, plan_steps, run_start};
use rune::{AnimRate, Color, Direction, El, Icon, LoopSpec, TextStyle, Tx, col, el, icon, row, text};

use crate::TimelineHost;
use crate::focus::FocusExt as _;
use crate::palette::Pal;
use crate::style::{UI, arrow, readable};
use crate::turns::Step;

/// The turn whose tail asks for its steps.
#[derive(Clone, Copy)]
pub(super) enum Turn {
    /// The newest, `live` while its run works.
    Newest { live: bool },
    /// A finished one, by its reply.
    Finished { anchor: usize },
}

/// A run's newest step list: the call that wrote it, and the messages up to where the run stands.
struct Found<'a> {
    run: &'a [Message],
    start: usize,
    tool: &'a ToolPart,
    live: bool,
}

impl Found<'_> {
    fn id(&self) -> &str {
        self.run[self.start].id()
    }

    /// A list the reader opened or closed stays so while its run works; the run's end closes it.
    fn fold(&self) -> String {
        format!("steps-{}{}", self.id(), if self.live { "" } else { ":done" })
    }

    fn version(&self) -> u64 {
        let mut h = DefaultHasher::new();
        (self.id(), &*self.tool.id, self.tool.payload.summary().input.input_hash).hash(&mut h);
        h.finish()
    }
}

struct Plan {
    intro: Option<String>,
    steps: Vec<Todo>,
}

fn find<'a>(t: &'a Transcript, revert: Option<&str>, turn: Turn) -> Option<Found<'a>> {
    let (end, live) = match turn {
        Turn::Newest { live } => (t.visible_len(revert), live),
        Turn::Finished { anchor } => (run_end(&t.messages, anchor)?, false),
    };
    let run = &t.messages[..end];
    let start = run_start(run);
    latest_plan_tool(run, start).map(|(_, tool)| Found { run, start, tool, live })
}

/// Where the run ended with the turn that replied at `reply`. `None` when it went on past that
/// turn, so a later one shows its steps: with a message sent while it worked, or on its own (a
/// goal's next round, a job that came back).
fn run_end(messages: &[Message], reply: usize) -> Option<usize> {
    let mut rested = false;
    for (i, m) in messages.iter().enumerate().skip(reply + 1) {
        match m {
            Message::Notice(n) => rested |= matches!(n.kind, NoticeKind::Idle(..)),
            // A turn can work on after its last words.
            Message::Assistant(_) if !rested => {}
            Message::User { .. } if rested => return Some(i),
            Message::User { .. } | Message::Note { .. } | Message::Assistant(_) => return None,
            Message::Compaction(_) => {}
        }
    }
    Some(messages.len())
}

/// Whether the run that ends `messages` has a step list. The status line under it then says that the
/// agent is thinking, so the thought it is writing is a row like any finished one.
pub(crate) fn listed(messages: &[Message]) -> bool {
    latest_plan_tool(messages, run_start(messages)).is_some()
}

/// Gives a running thought's row the look of a finished one while the run has a step list, and
/// says whether it did.
pub(super) fn hush(t: &Transcript, live: bool, steps: &mut [Step]) -> bool {
    if !live || !listed(&t.messages) {
        return false;
    }
    for step in steps {
        if let Step::Thought { took_ms, .. } = step {
            took_ms.get_or_insert(0);
        }
    }
    true
}

/// What the card shows, for its row's memo; 0 without one.
pub(super) fn stamp<S: TimelineHost>(s: &S, t: &Transcript, turn: Turn) -> u64 {
    find(t, s.session_revert(&t.session), turn).map_or(0, |found| {
        let mut h = DefaultHasher::new();
        (found.version(), found.live, crate::disclosure::is_open(s, &found.fold(), found.live)).hash(&mut h);
        h.finish()
    })
}

pub(super) fn card<S: TimelineHost>(s: &S, p: &Pal, t: &Transcript, row_key: &str, turn: Turn) -> Option<El> {
    let found = find(t, s.session_revert(&t.session), turn)?;
    let plan = plan_of(&found);
    let (live, fold, header) = (found.live, found.fold(), format!("steps-head-{}", found.id()));
    let open = crate::disclosure::is_open(s, &fold, live);
    let head = head(p, &plan, live, open)?.key(header.clone());
    let row_key = row_key.to_owned();
    let head = head.on_press(move |s: &mut S, tx: &mut Tx| {
        let open = !crate::disclosure::is_open(s, &fold, live);
        crate::disclosure::set_open(s, &fold, open);
        crate::disclosure::anchor(s, tx, open, &row_key, &header);
    });
    let still = s.reduced_motion() || s.software_decorative_reduced();
    let card = col().key("steps").w_full().mt(ABOVE).child(head).children(open.then(|| list(p, &plan.steps, live, still)));
    Some(if live || open { card.radius(12.0).fill(p.layer1).border(1.0, p.border_muted) } else { card })
}

/// Reading a list unpacks the calls that wrote it, so the ones drawn last are kept, newest first.
fn plan_of(found: &Found<'_>) -> Rc<Plan> {
    const KEPT: usize = 8;
    thread_local! {
        static PLANS: RefCell<Vec<(u64, Rc<Plan>)>> = const { RefCell::new(Vec::new()) };
    }
    let version = found.version();
    PLANS.with_borrow_mut(|plans| {
        if let Some((_, plan)) = plans.iter().find(|(v, _)| *v == version) {
            return Rc::clone(plan);
        }
        let plan = Rc::new(Plan { intro: plan_intro(found.run, found.start), steps: plan_steps(&found.tool.payload.input()) });
        plans.insert(0, (version, Rc::clone(&plan)));
        plans.truncate(KEPT);
        plan
    })
}

/// While the run works: what it is about to do, in bold, and how many steps are done. After: one
/// quiet line that opens the list again. `None` when every step was dropped.
fn head(p: &Pal, plan: &Plan, live: bool, open: bool) -> Option<El> {
    let of = |status| plan.steps.iter().filter(|step| step.status == status).count();
    let (done, total) = (of(TodoStatus::Completed), plan.steps.len() - of(TodoStatus::Cancelled));
    if total == 0 {
        return None;
    }
    let all = done == total;
    let counted = if all { t!("rune.steps.all").to_owned() } else { plural!("rune.steps.some", total, done = done) };
    let title = match &plan.intro {
        _ if !live => counted.clone(),
        Some(intro) => intro.clone(),
        None => t!("rune.steps.title").to_owned(),
    };
    let boxed = live || open;
    let (pad, top) = if boxed { (PAD, 10.0) } else { (0.0, 2.0) };
    let (font, color) = if boxed { (TITLE, p.text) } else { (STEP, p.muted) };
    let label = if live { format!("{title} {counted}") } else { counted };
    let title = text(title).key("text").dir(Direction::Auto).font(font).color(color).wrap();
    // In a card the title has all the room beside the count, and wraps there. On its own the line hugs its words.
    let words = el().key("words").shrink().min_w(0.0);
    let words = if boxed { words.grow(1.0).child(title.w_full()) } else { words.child(title) };
    let head = row().role("button").label(label).expanded(open).w_full().min_w(0.0).px(pad).py(top).gap(8.0)
        .radius(11.0).focus_inset(p).hover_group_focus()
        .children((!live).then(|| mark(p, if all { TodoStatus::Completed } else { TodoStatus::Pending }, true)))
        .child(words)
        .children(live.then(|| {
            rune::el::text_fmt(format_args!("{done}/{total}")).key("count").dir(Direction::Ltr).font(UI.features("\"tnum\"").lh(20.0)).color(p.muted)
        }))
        .child(el().key("arrow").h(20.0).center().child(arrow(p, open)).group_opacity(if open { 1.0 } else { 0.55 }, 1.0));
    Some(if boxed { head.hover(p.hover).press(p.pressed) } else { head })
}

fn list(p: &Pal, steps: &[Todo], live: bool, still: bool) -> El {
    let shown = window(steps, live);
    let more = |key: &str, status: TodoStatus, count: usize| {
        (count > 0).then(|| line(p, key.to_owned(), (status, still), text(plural!("ui.common.moreCount", count)).color(p.muted)))
    };
    let (earlier, later) = (shown.start, steps.len() - shown.end);
    col().key("list").w_full().px(PAD).pt(2.0).pb(12.0).gap(6.0)
        .children(more("earlier", TodoStatus::Completed, earlier))
        .children(steps[shown].iter().enumerate().map(|(k, step)| {
            let color = match step.status {
                TodoStatus::InProgress => p.text,
                TodoStatus::Cancelled => p.faint,
                TodoStatus::Pending | TodoStatus::Completed => p.muted,
            };
            let words = readable(p, text(step.content.clone()).color(color).wrap().w_full());
            let dropped = step.status == TodoStatus::Cancelled;
            let words = if dropped { words.strikes([(0, step.content.len(), None)]) } else { words };
            line(p, format!("step-{}", earlier + k), (step.status, still), words)
        }))
        .children(more("later", TodoStatus::Pending, later))
}

/// A step's mark, with its words beside it.
fn line(p: &Pal, key: String, (status, still): (TodoStatus, bool), words: El) -> El {
    row().key(key).w_full().gap(10.0).child(mark(p, status, still))
        .child(el().key("words").grow(1.0).shrink().min_w(0.0).child(words.dir(Direction::Auto).font(STEP)))
}

/// How far a goal is between two of its rounds, as the server wrote it (`packages/core/src/plugin/goal.ts`): the marks
/// its items start with are drawn as a step's, and the line over the items stands out as their title.
pub(crate) fn report(p: &Pal, report: &str) -> El {
    fn item(line: &str) -> Option<(TodoStatus, &str)> {
        let done = line.strip_prefix("✓ ").map(|words| (TodoStatus::Completed, words));
        done.or_else(|| line.strip_prefix("○ ").map(|words| (TodoStatus::Pending, words)))
    }
    let words = |words: &str| readable(p, text(words).color(p.muted).wrap().w_full());
    let lines: Vec<_> = report.lines().collect();
    let rows = lines.iter().enumerate().map(|(k, &said)| {
        let key = format!("line-{k}");
        if let Some((status, said)) = item(said) {
            return line(p, key, (status, true), words(said));
        }
        let title = lines.get(k + 1).is_some_and(|next| item(next).is_some());
        let said = words(said).key(key).dir(Direction::Auto).mt(if k > 0 { 4.0 } else { 0.0 });
        if title { said.font(TITLE).color(p.text) } else { said.font(STEP) }
    });
    col().key("report").w_full().px(PAD).pt(10.0).pb(12.0).gap(6.0).radius(12.0).fill(p.layer1).border(1.0, p.border_muted).children(rows)
}

/// The steps a list shows: all of them, but for a long one still being worked on, those around
/// the step in hand.
fn window(steps: &[Todo], live: bool) -> Range<usize> {
    const SHOWN: usize = 7;
    // One step past them takes no more room than saying there is one more.
    if !live || steps.len() <= SHOWN + 1 {
        return 0..steps.len();
    }
    let first = |status| steps.iter().position(|step| step.status == status);
    let now = first(TodoStatus::InProgress).or_else(|| first(TodoStatus::Pending)).unwrap_or(steps.len());
    let from = now.saturating_sub(2).min(steps.len() - SHOWN);
    from..from + SHOWN
}

/// A step's mark, centred on its first line. One mark fades into the next in place.
fn mark(p: &Pal, status: TodoStatus, still: bool) -> El {
    let layer = |shape: &'static Icon, color: Color| icon(shape, 16.0).key(shape.name).absolute(0.0, 0.0).color(color);
    let (key, layers) = match status {
        TodoStatus::Pending => ("waiting", vec![layer(&WAITING, p.icon_faint)]),
        TodoStatus::InProgress => {
            let arc = layer(&ARC, p.icon);
            let arc = if still { arc } else { arc.looping(LoopSpec::rotation(1.0).fps(AnimRate::DEFAULT_ICON_FPS)) };
            ("now", vec![layer(&RING, p.icon).opacity(0.25), arc])
        }
        TodoStatus::Completed => ("done", vec![layer(&DISC, p.icon_muted), layer(&TICK, p.layer1)]),
        TodoStatus::Cancelled => ("dropped", vec![layer(&DROPPED, p.icon_faint)]),
    };
    el().key("mark").size(16.0, 16.0).mt(2.0).a11y_hidden().child(el().key(key).size(16.0, 16.0).absolute(0.0, 0.0).children(layers))
}

const PAD: f32 = 12.0;
/// The room over the card; under it the status line and the reply's footer keep their own.
const ABOVE: f32 = 14.0;
const TITLE: TextStyle = TextStyle::new(13.0, 600.0).lh(20.0).tracking(-0.04);
const STEP: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0).tracking(-0.04);

static WAITING: Icon = Icon {
    name: "steps-waiting",
    view: 16.0,
    body: r#"<path d="M14.09 6.59A6.25 6.25 0 0 1 14.09 9.41M13.3 11.31A6.25 6.25 0 0 1 11.31 13.3M9.41 14.09A6.25 6.25 0 0 1 6.59 14.09M4.69 13.3A6.25 6.25 0 0 1 2.7 11.31M1.91 9.41A6.25 6.25 0 0 1 1.91 6.59M2.7 4.69A6.25 6.25 0 0 1 4.69 2.7M6.59 1.91A6.25 6.25 0 0 1 9.41 1.91M11.31 2.7A6.25 6.25 0 0 1 13.3 4.69" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
};
static RING: Icon = Icon {
    name: "steps-ring",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
};
static ARC: Icon = Icon {
    name: "steps-arc",
    view: 16.0,
    body: r#"<path d="M8 1.75A6.25 6.25 0 0 1 13.41 11.13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>"#,
};
static DISC: Icon = Icon { name: "steps-disc", view: 16.0, body: r#"<circle cx="8" cy="8" r="7" fill="currentColor"/>"# };
static TICK: Icon = Icon {
    name: "steps-tick",
    view: 16.0,
    body: r#"<path d="M5 8.25L7.1 10.35L11 6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
static DROPPED: Icon = Icon {
    name: "steps-dropped",
    view: 16.0,
    body: r#"<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M3.75 12.25L12.25 3.75" fill="none" stroke="currentColor" stroke-width="1.5"/>"#,
};
