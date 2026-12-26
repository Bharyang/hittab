//! The open project's pull requests: the list, one request with its checks, comments and changes, a
//! reply or a review, merging it, and handing what is wrong with it to the AI. The server talks to
//! GitHub with the sign-in Git already has. Opens from the chat's top-right menu and the palette.

mod fix;
mod view;

use hittab_i18n::t;
use hittab_kernel::Slot;
use hittab_kit::client::Server;
use hittab_search::query::percent_encode;
use rune::{TextEdit, Tx};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::time::Duration;

use crate::App;
use crate::jobs::Apply;

pub(crate) use view::{ICON, view};

pub(crate) const OVERLAY_ID: &str = "dialog.pulls";
/// GitHub can take its time with a merge.
const PATIENCE: Duration = Duration::from_secs(90);
/// The sign-in window waits for a person.
const SIGN_IN_PATIENCE: Duration = Duration::from_secs(320);

pub(crate) static PULLS: Slot<Pulls> = Slot::new();

#[derive(Default)]
pub(crate) struct Pulls {
    pub state: State,
    pub reply: TextEdit,
    /// The project it was opened for, whatever is shown behind it later.
    directory: String,
    /// The last thing asked of the server; an answer to anything older is ignored.
    attempt: u64,
}

#[derive(Default)]
pub(crate) enum State {
    #[default]
    Closed,
    /// Reading the list, or one request.
    Reading,
    List(List),
    SigningIn,
    Open(Box<Open>),
    /// The list or the request at `number` couldn't be read.
    Failed { why: String, number: Option<u64> },
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Access {
    Ready,
    SignIn,
    Unsupported,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct List {
    pub access: Access,
    #[serde(default)]
    pub repository: String,
    pub items: Vec<Pull>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Standing {
    None,
    Running,
    Passed,
    Failed,
    Skipped,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Pull {
    pub number: u64,
    pub title: String,
    pub author: String,
    pub branch: String,
    pub base: String,
    pub url: String,
    pub state: String,
    pub checks: Standing,
    pub review: String,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Check {
    pub name: String,
    pub state: Standing,
    pub url: Option<String>,
    pub job: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Comment {
    pub author: String,
    pub body: String,
    pub verdict: Option<String>,
    pub file: Option<String>,
    pub line: Option<u64>,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct File {
    pub file: String,
    pub additions: u64,
    pub deletions: u64,
    pub patch: Option<String>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Way {
    Merge,
    Squash,
    Rebase,
}

impl Way {
    fn id(self) -> &'static str {
        match self {
            Way::Merge => "merge",
            Way::Squash => "squash",
            Way::Rebase => "rebase",
        }
    }
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Detail {
    pub pull: Pull,
    pub body: String,
    pub head: String,
    pub mine: bool,
    pub checks: Vec<Check>,
    pub comments: Vec<Comment>,
    pub files: Vec<File>,
    pub changed: usize,
    pub ways: Vec<Way>,
    pub blocked: Option<String>,
}

/// What is going on with the request in view.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Step {
    Looking,
    /// The person is asked whether to merge.
    Confirming,
    Sending,
}

pub(crate) struct Open {
    pub detail: Detail,
    pub step: Step,
    pub failed: Option<String>,
    /// The files whose changes are unfolded.
    pub unfolded: Vec<usize>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Reply {
    Comment,
    Approve,
    Changes,
}

pub(crate) fn is_open(s: &App) -> bool {
    !matches!(s.kernel.slots.get(&PULLS).state, State::Closed)
}

pub(crate) fn open(s: &mut App, tx: &mut Tx) {
    let Some(directory) = crate::connect::ConnectHost::agent_directory_ref(s).map(|d| d.into_owned()) else { return };
    s.kernel.slots.get_mut(&PULLS).directory = directory;
    list(s, tx);
}

pub(crate) fn close(s: &mut App, tx: &mut Tx) {
    tx.instant();
    let pulls = s.kernel.slots.get_mut(&PULLS);
    pulls.state = State::Closed;
    pulls.reply = TextEdit::default();
    pulls.attempt += 1;
    hittab_kernel::AppOverlays::on_overlay_closed(s, OVERLAY_ID);
}

fn at(path: &str, directory: &str) -> String {
    format!("/api/experimental/vcs/pull{path}?location%5Bdirectory%5D={}", percent_encode(directory))
}

/// Runs `work` for the project and hands its answer to `then`, unless something newer was asked.
fn ask<F, W, A, T>(s: &mut App, work: W, then: T)
where
    W: FnOnce(Server, String) -> F + Send + 'static,
    F: Future<Output = A> + Send + 'static,
    A: Send + 'static,
    T: FnOnce(&mut App, A, &mut Tx) + Send + 'static,
{
    let pulls = s.kernel.slots.get_mut(&PULLS);
    pulls.attempt += 1;
    let (attempt, directory) = (pulls.attempt, pulls.directory.clone());
    s.job_async(move |srv| async move {
        let answer = work(srv, directory).await;
        Box::new(move |s: &mut App, tx: &mut Tx| {
            if s.kernel.slots.untracked(&PULLS).attempt == attempt {
                tx.instant();
                then(s, answer, tx);
            }
        }) as Apply
    });
}

async fn read<T: DeserializeOwned>(srv: &Server, path: &str) -> Result<T, String> {
    let answer = srv.call_within("GET", path, None, PATIENCE).await?;
    T::deserialize(&answer["data"]).map_err(|e| e.to_string())
}

fn list(s: &mut App, tx: &mut Tx) {
    tx.instant();
    s.kernel.slots.get_mut(&PULLS).state = State::Reading;
    ask(
        s,
        |srv, directory| async move { read::<List>(&srv, &at("", &directory)).await },
        |s, found, _| s.kernel.slots.get_mut(&PULLS).state = found.map_or_else(|why| State::Failed { why, number: None }, State::List),
    );
}

fn sign_in(s: &mut App, tx: &mut Tx) {
    tx.instant();
    s.kernel.slots.get_mut(&PULLS).state = State::SigningIn;
    ask(
        s,
        |srv, directory| async move { srv.call_within("POST", &at("/sign-in", &directory), None, SIGN_IN_PATIENCE).await.map(drop) },
        |s, signed, tx| match signed {
            Ok(()) => list(s, tx),
            Err(why) => s.kernel.slots.get_mut(&PULLS).state = State::Failed { why, number: None },
        },
    );
}

fn show(s: &mut App, number: u64, tx: &mut Tx) {
    tx.instant();
    let pulls = s.kernel.slots.get_mut(&PULLS);
    pulls.state = State::Reading;
    pulls.reply = TextEdit::default();
    ask(
        s,
        move |srv, directory| async move { read::<Detail>(&srv, &at(&format!("/{number}"), &directory)).await },
        move |s, found, _| {
            s.kernel.slots.get_mut(&PULLS).state = match found {
                Ok(detail) => State::Open(Box::new(Open { detail, step: Step::Looking, failed: None, unfolded: Vec::new() })),
                Err(why) => State::Failed { why, number: Some(number) },
            };
        },
    );
}

fn in_view(s: &mut App) -> Option<&mut Open> {
    match &mut s.kernel.slots.get_mut(&PULLS).state {
        State::Open(open) => Some(open),
        _ => None,
    }
}

fn fold(s: &mut App, file: usize, tx: &mut Tx) {
    tx.instant();
    let Some(open) = in_view(s) else { return };
    match open.unfolded.iter().position(|x| *x == file) {
        Some(at) => drop(open.unfolded.remove(at)),
        None => open.unfolded.push(file),
    }
}

/// Asks before merging, or goes back to looking.
fn confirm(s: &mut App, asking: bool, tx: &mut Tx) {
    tx.instant();
    let Some(open) = in_view(s) else { return };
    if open.step != Step::Sending {
        open.failed = None;
        open.step = if asking { Step::Confirming } else { Step::Looking };
    }
}

/// Sends `body` about the request in view, then `done`; a refusal is shown under the request.
fn send(s: &mut App, path: &'static str, body: Value, done: fn(&mut App, u64, &mut Tx), tx: &mut Tx) {
    let Some(open) = in_view(s) else { return };
    tx.instant();
    open.failed = None;
    open.step = Step::Sending;
    let number = open.detail.pull.number;
    ask(
        s,
        move |srv, directory| async move { srv.call_within("POST", &at(&format!("/{number}/{path}"), &directory), Some(body), PATIENCE).await.map(drop) },
        move |s, sent, tx| match sent {
            Ok(()) => done(s, number, tx),
            Err(why) => {
                if let Some(open) = in_view(s) {
                    open.failed = Some(why);
                    open.step = Step::Looking;
                }
            }
        },
    );
}

fn reply(s: &mut App, kind: Reply, tx: &mut Tx) {
    let words = s.kernel.slots.untracked(&PULLS).reply.text.trim().to_owned();
    let Some(open) = in_view(s) else { return };
    if open.step == Step::Sending {
        return;
    }
    if words.is_empty() && kind != Reply::Approve {
        open.failed = Some(t!("rune.pulls.needWords").to_owned());
        return tx.focus("pulls-reply", false);
    }
    let kind = match kind {
        Reply::Comment => "comment",
        Reply::Approve => "approve",
        Reply::Changes => "changes",
    };
    send(s, "reply", json!({ "kind": kind, "body": words }), |s, number, tx| {
        crate::status_toast::succeed(s, t!("rune.pulls.sent"), t!("rune.pulls.sent.body"));
        show(s, number, tx);
    }, tx);
}

fn merge(s: &mut App, way: Way, tx: &mut Tx) {
    let Some(open) = in_view(s) else { return };
    if open.step != Step::Confirming {
        return;
    }
    let body = json!({ "way": way.id(), "head": open.detail.head });
    send(s, "merge", body, |s, number, tx| {
        crate::status_toast::succeed(s, t!("rune.pulls.merged"), t!("rune.pulls.merged.body", number = number));
        list(s, tx);
    }, tx);
}

#[cfg(all(not(target_arch = "wasm32"), feature = "knobs"))]
mod scenes {
    use super::{Detail, List, Open, PULLS, State, Step};
    use crate::App;
    use serde::Deserialize;
    use serde_json::{Value, json};

    fn pull(number: u64, title: &str, checks: &str, review: &str, state: &str) -> Value {
        json!({ "number": number, "title": title, "author": "sam", "branch": "fix-reconnect", "base": "main", "url": "https://github.com/acme/lumen/pull/41", "state": state, "checks": checks, "review": review })
    }
    fn at(s: &mut App, state: State) {
        s.kernel.slots.get_mut(&PULLS).state = state;
    }
    fn list(access: &str, items: Vec<Value>) -> State {
        List::deserialize(json!({ "access": access, "repository": "acme/lumen", "items": items })).map_or(State::Closed, State::List)
    }
    fn open(step: Step, unfolded: Vec<usize>) -> State {
        let detail = json!({
            "pull": pull(41, "Fix flaky reconnect in the event stream", "failed", "changes", "open"),
            "body": "Waits longer after each failure, and starts over once the stream has been healthy for a minute.",
            "head": "abc", "mine": false,
            "checks": [
                { "name": "test (linux)", "state": "failed", "job": 2, "url": "https://github.com/acme/lumen/actions" },
                { "name": "test (windows)", "state": "running" },
                { "name": "lint", "state": "passed" },
                { "name": "deploy preview", "state": "skipped" },
            ],
            "comments": [
                { "author": "kim", "body": "One question about the cap, the rest looks good.", "verdict": "changes" },
                { "author": "kim", "body": "Should this be 30 seconds or a minute?", "file": "src/backoff.ts", "line": 12 },
            ],
            "files": [
                { "file": "src/backoff.ts", "additions": 3, "deletions": 1, "patch": "@@ -8,5 +8,7 @@ export class Backoff {\n   next() {\n-    return this.base\n+    const wait = this.base * 2 ** this.failures\n+    this.failures++\n+    return Math.min(wait, this.cap)\n   }" },
                { "file": "test/backoff.test.ts", "additions": 24, "deletions": 0, "patch": "@@ -0,0 +1 @@\n+import { expect } from \"bun:test\"" },
            ],
            "changed": 2, "ways": ["squash", "merge"],
        });
        Detail::deserialize(detail).map_or(State::Closed, |detail| State::Open(Box::new(Open { detail, step, failed: None, unfolded })))
    }

    rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
        ("pulls", |s| at(s, list("ready", vec![
            pull(41, "Fix flaky reconnect in the event stream", "failed", "changes", "open"),
            pull(40, "Add a dark theme to the status page", "passed", "approved", "open"),
            pull(38, "Try the new upload queue", "running", "none", "draft"),
        ]))),
        ("pulls-empty", |s| at(s, list("ready", Vec::new()))),
        ("pulls-sign-in", |s| at(s, list("signin", Vec::new()))),
        ("pulls-open", |s| at(s, open(Step::Looking, vec![0]))),
        ("pulls-merge", |s| at(s, open(Step::Confirming, Vec::new()))),
    ]);
}
