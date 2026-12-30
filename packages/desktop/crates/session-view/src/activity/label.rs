//! What the agent did between two messages, said in one quiet line anyone can read: "Created 2 files +119, ran 6
//! commands". Subagents never count: each is a row of its own (upstream#64017). Every count comes from the
//! steps' parts, never from the rows drawn (`timeline/facts.ts`' `summarize`, #65012).

use std::collections::{HashMap, HashSet};

use hittab_kit::model::{FileChangeStatus, ToolStatus, ToolSummary};

use super::events::{self, Event, Kind, Verb};
use super::rules::{self, Layout, Mode};
use crate::turns::Step;

/// One thing the line says was done: "Created 2 files +119".
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Part {
    /// The kind of work, which keeps its place on screen while its count grows.
    pub id: &'static str,
    /// The words before the count: "Created".
    pub verb: String,
    /// The count and what was counted: "2 files", or "a file" for one.
    pub what: String,
    pub count: usize,
    /// Lines added and removed.
    pub lines: (u64, u64),
}

impl Part {
    /// `phrase` ("Created 2 files") cut where its count stands, or after its first word where it has none.
    fn new(id: &'static str, count: usize, lines: (u64, u64), phrase: &str) -> Self {
        let at = phrase.find(|c: char| c.is_ascii_digit()).or_else(|| phrase.find(' ')).unwrap_or(phrase.len());
        let (verb, what) = phrase.split_at(at);
        Self { id, verb: verb.trim().to_owned(), what: what.trim().to_owned(), count, lines }
    }

    /// "+119", or nothing when no line went in.
    pub fn added(&self) -> Option<String> {
        (self.lines.0 > 0).then(|| format!("+{}", self.lines.0))
    }

    /// "−4", or nothing when no line went out.
    pub fn removed(&self) -> Option<String> {
        (self.lines.1 > 0).then(|| format!("\u{2212}{}", self.lines.1))
    }

    fn text(&self) -> String {
        let words = [Some(self.verb.clone()), Some(self.what.clone()), self.added(), self.removed()];
        words.into_iter().flatten().filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct Activity {
    pub parts: Vec<Part>,
}

impl Activity {
    /// The whole line, as its button names it.
    pub fn text(&self) -> String {
        self.parts.iter().map(Part::text).collect::<Vec<_>>().join(", ")
    }
}

/// The event a step is, where it is one: a subagent or background shell call, or a notice of
/// one reporting back.
pub fn step_event(st: &Step) -> Option<Event> {
    if let Some(t) = st.tool_ref() {
        let sum = t.summary();
        return (rules::rule_summary(t.name, sum).layout == Layout::Event)
            .then(|| events::tool_event_summary(t.id, t.name, t.status, sum))
            .flatten();
    }
    match st {
        Step::Notice(n) => events::notice_event(n),
        _ => None,
    }
}

/// What each background shell in a group did (`workEvents`): one that reports back in the group
/// that started it counts once, as how it ended.
///
/// Each step's event is built once, and the launch and report indexes borrow their ids from
/// those events, so no lookup allocates a key. Groups with no events return `Vec::new()` with zero
/// heap allocations, and single-source groups (only tool events or only notices) return directly
/// without allocating match indexes.
pub fn work_events(steps: &[Step]) -> Vec<Event> {
    /// What becomes of a step's event once launches and reports are matched.
    enum Fate { Drop, Keep, Ended { verb: Verb, failed: bool, shell_result: Option<std::sync::Arc<hittab_kit::model::ShellFinished>> } }
    /// Which event sources have been pushed into `out`; tracks per-item origin only once both appear.
    enum Seen { None, Tools, Notices, Mixed(Vec<bool>) }
    let mut out = Vec::new();
    let mut seen = Seen::None;
    for st in steps {
        let Some(ev) = step_event(st) else { continue };
        let notice = matches!(st, Step::Notice(_));
        if !notice && st.tool_ref().is_none() {
            continue;
        }
        seen = match (seen, notice) {
            (Seen::None | Seen::Tools, false) => Seen::Tools,
            (Seen::None | Seen::Notices, true) => Seen::Notices,
            (Seen::Tools, true) | (Seen::Notices, false) => {
                let mut flags = Vec::with_capacity(out.len() + 1);
                flags.resize(out.len(), !notice);
                flags.push(notice);
                Seen::Mixed(flags)
            }
            (Seen::Mixed(mut flags), n) => {
                flags.push(n);
                Seen::Mixed(flags)
            }
        };
        out.push(ev);
    }
    let Seen::Mixed(is_notice) = seen else { return out };
    let fates: Option<Vec<Fate>> = 'match_events: {
        let launched: HashSet<(Kind, &str)> = out
            .iter()
            .zip(&is_notice)
            .filter(|&(_, &notice)| !notice)
            .filter_map(|(e, _)| events::work_key(e))
            .collect();
        if launched.is_empty() {
            break 'match_events None;
        }
        // Like the `collect` into a map it replaces: a later report of the same work wins.
        let reports: HashMap<(Kind, &str), &Event> = out
            .iter()
            .zip(&is_notice)
            .filter(|&(_, &notice)| notice)
            .filter_map(|(e, _)| events::work_key(e).map(|key| (key, e)))
            .collect();
        if reports.is_empty() {
            break 'match_events None;
        }
        Some(
            out.iter()
                .zip(&is_notice)
                .map(|(e, &notice)| {
                    if notice {
                        if events::work_key(e).is_none_or(|key| !launched.contains(&key)) { Fate::Keep } else { Fate::Drop }
                    } else {
                        match events::work_key(e).and_then(|key| reports.get(&key)) {
                            Some(o) if e.verb == Verb::Started => Fate::Ended { verb: o.verb, failed: o.failed, shell_result: o.shell_result.clone() },
                            _ => Fate::Keep,
                        }
                    }
                })
                .collect(),
        )
    };
    let Some(fates) = fates else { return out };
    let mut fates = fates.into_iter();
    out.retain_mut(|e| match fates.next() {
        Some(Fate::Keep) => true,
        Some(Fate::Ended { verb, failed, shell_result }) => {
            e.verb = verb;
            e.failed = failed;
            e.running = false;
            if let Some(sr) = shell_result {
                e.shell_result = Some(sr);
            }
            true
        }
        Some(Fate::Drop) | None => false,
    });
    out
}

/// What a group's calls did, whether made directly or by a script.
#[derive(Default)]
struct Counts<'s> {
    /// Each changed file, with what became of it and the lines that went in and out.
    files: HashMap<&'s str, (FileChangeStatus, (u64, u64))>,
    reads: HashSet<&'s str>,
    runs: usize,
    browser: usize,
    computer: usize,
    used: usize,
    asked: usize,
    searches: usize,
    web: usize,
    pages: usize,
    skills: usize,
}

impl<'s> Counts<'s> {
    /// One change to `path`. A file made here stays made, however often it is edited after.
    fn change(&mut self, path: &'s str, status: Option<FileChangeStatus>, (added, removed): (u64, u64)) {
        let now = status.unwrap_or(FileChangeStatus::Modified);
        let (was, lines) = self.files.entry(path).or_insert((now, (0, 0)));
        if *was != FileChangeStatus::Added || now != FileChangeStatus::Modified {
            *was = now;
        }
        *lines = (lines.0.saturating_add(added), lines.1.saturating_add(removed));
    }

    fn call(&mut self, name: &str, summary: &'s ToolSummary, rule: rules::Rule) {
        // A call still being written has no path yet, and is one file all the same.
        let path = summary.input.path().unwrap_or_default();
        match (rule.mode, rule.name) {
            (Mode::Edit, _) if summary.files().is_empty() => self.change(path, None, (0, 0)),
            (Mode::Edit, _) => {
                for f in summary.files() {
                    self.change(&f.file, f.status, (f.additions, f.deletions));
                }
            }
            (Mode::Run, _) => self.runs += 1,
            (_, "read") => {
                self.reads.insert(path);
            }
            (_, "glob" | "grep" | "list") => self.searches += 1,
            (_, "websearch") => self.web += 1,
            (_, "webfetch") => self.pages += 1,
            (_, "skill") => self.skills += 1,
            _ if rules::current_name(name) == crate::turns::codemode::CODEMODE_LLM_TOOL => self.asked += 1,
            _ => self.tool(name),
        }
    }

    /// A call of a tool with no words of its own. The browser and the computer are named, however often they were used.
    fn tool(&mut self, name: &str) {
        match name {
            "computer" => self.computer = 1,
            _ if rules::in_browser(name) => self.browser = 1,
            _ => self.used += 1,
        }
    }

    /// A script as the calls it made (`stepFacts`, `packages/session-ui/src/timeline/facts.ts:307-350`,
    /// `hittab#66650`), or false when it made none. The files it changed are steps of their own.
    fn script(&mut self, summary: &'s ToolSummary) -> bool {
        let Some(made) = summary.execute().map(|e| &e.group).filter(|g| g.any) else { return false };
        self.reads.extend(made.reads.iter().map(|r| &**r));
        self.runs += made.runs;
        for name in made.tools.iter().filter(|name| !rules::rule_bg(name, false).hidden) {
            self.tool(name);
        }
        self.asked += made.model_calls;
        self.searches += made.searches;
        self.web += made.web_searches;
        self.pages += made.pages;
        self.skills += made.skills;
        true
    }

    /// How many files ended up `status`, and the lines that went in and out of them.
    fn changed(&self, status: FileChangeStatus) -> (usize, (u64, u64)) {
        self.files.values().filter(|(is, _)| *is == status).fold((0, (0, 0)), |(n, (added, removed)), (_, lines)| {
            (n + 1, (added.saturating_add(lines.0), removed.saturating_add(lines.1)))
        })
    }
}

/// "Ran 6 commands", or "Ran a command" for one.
fn phrase(id: &str, n: usize) -> String {
    use hittab_i18n::plural;
    match id {
        "created" => plural!("rune.work.created", n),
        "edited" => plural!("rune.work.edited", n),
        "deleted" => plural!("rune.work.deleted", n),
        "ran" => plural!("rune.work.ran", n),
        "asked" => plural!("rune.work.asked", n),
        "read" => plural!("rune.work.read", n),
        "searched" => plural!("rune.work.searched", n),
        "web" => plural!("rune.work.web", n),
        "pages" => plural!("rune.work.pages", n),
        "skills" => plural!("rune.work.skills", n),
        "started" => plural!("rune.work.started", n),
        "finished" => plural!("rune.work.finished", n),
        "stopped" => plural!("rune.work.stopped", n),
        "browser" => hittab_i18n::t!("rune.work.browser").to_owned(),
        "computer" => hittab_i18n::t!("rune.work.computer").to_owned(),
        "missed" => plural!("rune.work.missed", n),
        _ => plural!("rune.work.used", n),
    }
}

/// `phrase` as it reads after another one: "ran 6 commands".
fn continued(phrase: &str) -> String {
    let mut rest = phrase.chars();
    rest.next().into_iter().flat_map(char::to_lowercase).chain(rest).collect()
}

/// A group's line, or `None` for one with neither calls nor work that runs on. With `script_steps`
/// (`full_codemode`, `hittab#66650`), a script counts as the calls it made rather than as itself.
pub fn activity_with(steps: &[Step], script_steps: bool) -> Option<Activity> {
    let mut counts = Counts::default();
    // Scripts that made no calls: each counts as itself, but only when nothing else in its group does
    // beside its own file changes (`withoutFallbacks`, `timeline/facts.ts:313-323`, `hittab#67428`).
    let mut bare: Vec<&str> = Vec::new();
    // `missed`: commands that haven't started, or never did, and edits that failed. Nothing came of them yet.
    let (mut scripts, mut missed, mut alone) = (0, 0, true);
    for st in steps {
        let Some(t) = st.tool_ref() else { continue };
        let sum = t.summary();
        let rule = rules::rule_summary(t.name, sum);
        if rule.layout == Layout::Event {
            continue;
        }
        let waiting = rule.name == "shell" && !sum.from_execute() && !rules::shell_started(t.status, sum);
        if waiting || (rule.mode == Mode::Edit && *t.status == ToolStatus::Error && sum.files().is_empty()) {
            missed += 1;
            continue;
        }
        // A flattened error describes the calls alongside it, not an extra command.
        if (script_steps || sum.script_error()) && rule.name == "execute" {
            scripts += 1;
            if counts.script(sum) {
                alone = false;
            } else {
                bare.push(t.id);
            }
            continue;
        }
        alone = false;
        counts.call(t.name, sum, rule);
    }
    for st in steps {
        let &Step::Change { script, file, .. } = st else { continue };
        if !file.file.is_empty() {
            counts.change(&file.file, file.status, (file.additions, file.deletions));
            alone &= bare.contains(&script);
        }
    }
    let (buckets, _) = events::summarize_shells(&work_events(steps));
    if alone && buckets.is_empty() {
        counts.runs += bare.len();
    }
    let shells = |verb: Verb| buckets.iter().find(|b| b.verb == verb).map_or(0, |b| b.count);
    let of = |n: usize| (n, (0u64, 0u64));
    // What changed comes first, then what ran, then what was only looked at.
    let done = [
        ("created", counts.changed(FileChangeStatus::Added)),
        ("edited", counts.changed(FileChangeStatus::Modified)),
        ("deleted", counts.changed(FileChangeStatus::Deleted)),
        ("ran", of(counts.runs + shells(Verb::Ran))),
        ("browser", of(counts.browser)),
        ("computer", of(counts.computer)),
        ("used", of(counts.used)),
        ("asked", of(counts.asked)),
        ("read", of(counts.reads.len())),
        ("searched", of(counts.searches)),
        ("web", of(counts.web)),
        ("pages", of(counts.pages)),
        ("skills", of(counts.skills)),
        ("started", of(shells(Verb::Started))),
        ("finished", of(shells(Verb::Finished))),
        ("stopped", of(shells(Verb::Stopped))),
    ];
    let mut parts: Vec<Part> = Vec::new();
    for (id, (n, lines)) in done {
        if n == 0 {
            continue;
        }
        let said = phrase(id, n);
        let said = if parts.is_empty() { said } else { continued(&said) };
        parts.push(Part::new(id, n, lines, &said));
    }
    if !parts.is_empty() {
        return Some(Activity { parts });
    }
    let open = |st: &Step| st.tool_ref().is_some_and(|t| matches!(t.status, ToolStatus::Pending | ToolStatus::Running));
    let said = match (scripts, missed) {
        (0, 0) => return None,
        (0, _) if steps.iter().any(open) => hittab_i18n::t!("rune.live.command").to_owned(),
        (0, _) => phrase("missed", missed),
        _ => phrase("ran", scripts),
    };
    Some(Activity { parts: vec![Part::new("ran", 1, (0, 0), &said)] })
}
