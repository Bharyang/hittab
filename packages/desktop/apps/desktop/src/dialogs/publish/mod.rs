//! Commit, push and pull request for the open project: what changed, a message (the AI can write
//! it), and one button for each way on. Opens from the chat's header and the command palette.

mod view;

use hittab_i18n::t;
use hittab_kernel::Slot;
use hittab_kit::client::Server;
use hittab_search::query::percent_encode;
use rune::{TextEdit, Tx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

use crate::App;
use crate::jobs::Apply;
use crate::pickers::PickerHost as _;

pub(crate) use view::{header_button, view};

pub(crate) const OVERLAY_ID: &str = "dialog.publish";
/// The most of the changes the AI reads to write a message.
const READ: usize = 12_000;
/// How often a model the server doesn't have yet is asked for, a second apart.
const MODEL_ASKS: usize = 12;

pub(crate) static PUBLISH: Slot<Publish> = Slot::new();

#[derive(Default)]
pub(crate) struct Publish {
    pub message: TextEdit,
    pub state: State,
    pub failed: Option<String>,
    /// The project it was opened for, whatever is shown behind it later.
    directory: String,
    /// The last thing asked of the server; an answer to anything older is ignored.
    attempt: u64,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) enum State {
    #[default]
    Closed,
    Reading,
    /// The folder has no version control yet.
    NoGit,
    Ready(Project),
    Writing(Project),
    Sending(Project),
}

/// What there is to commit and push.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub(crate) struct Project {
    pub branch: Option<String>,
    pub remote: Option<String>,
    #[serde(default)]
    pub ahead: u64,
    #[serde(default)]
    pub pull: bool,
    #[serde(skip)]
    pub files: Vec<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Way {
    Commit,
    Push,
    Pull,
}

pub(crate) fn is_open(s: &App) -> bool {
    s.kernel.slots.get(&PUBLISH).state != State::Closed
}

pub(crate) fn can_open(s: &App) -> bool {
    crate::connect::ConnectHost::agent_directory_ref(s).is_some_and(|d| !d.is_empty() && !hittab_kit::path::is_scratch(&d))
}

pub(crate) fn open(s: &mut App, tx: &mut Tx) {
    let Some(directory) = crate::connect::ConnectHost::agent_directory_ref(s).map(|d| d.into_owned()) else { return };
    tx.instant();
    let publish = s.kernel.slots.get_mut(&PUBLISH);
    if publish.directory != directory {
        publish.message = TextEdit::default();
        publish.directory = directory;
    }
    publish.failed = None;
    read(s);
}

pub(crate) fn close(s: &mut App, tx: &mut Tx) {
    tx.instant();
    let publish = s.kernel.slots.get_mut(&PUBLISH);
    publish.state = State::Closed;
    publish.attempt += 1;
    hittab_kernel::AppOverlays::on_overlay_closed(s, OVERLAY_ID);
}

fn at(directory: &str) -> String {
    format!("location%5Bdirectory%5D={}", percent_encode(directory))
}

/// Runs `work` for the open project and hands its answer to `then`, unless something newer was asked.
fn ask<F, W, A>(s: &mut App, work: W, then: fn(&mut App, A, &mut Tx))
where
    W: FnOnce(Server, String) -> F + Send + 'static,
    F: Future<Output = A> + Send + 'static,
    A: Send + 'static,
{
    let publish = s.kernel.slots.get_mut(&PUBLISH);
    publish.attempt += 1;
    let (attempt, directory) = (publish.attempt, publish.directory.clone());
    s.job_async(move |srv| async move {
        let answer = work(srv, directory).await;
        Box::new(move |s: &mut App, tx: &mut Tx| {
            if s.kernel.slots.untracked(&PUBLISH).attempt == attempt {
                tx.instant();
                then(s, answer, tx);
            }
        }) as Apply
    });
}

fn read(s: &mut App) {
    s.kernel.slots.get_mut(&PUBLISH).state = State::Reading;
    ask(s, |srv, directory| async move { look(&srv, &directory).await }, |s, found, tx| {
        let publish = s.kernel.slots.get_mut(&PUBLISH);
        publish.state = match found {
            Ok(Some(project)) => State::Ready(project),
            Ok(None) => State::NoGit,
            Err(why) => {
                publish.failed = Some(why);
                State::Ready(Project::default())
            }
        };
        tx.focus("publish-message", false);
    });
}

async fn look(srv: &Server, directory: &str) -> Result<Option<Project>, String> {
    let at = at(directory);
    if srv.call("GET", &format!("/api/vcs?{at}"), None).await?["data"]["provider"].as_str() != Some("git") {
        return Ok(None);
    }
    let state = srv.call("GET", &format!("/api/experimental/vcs/publish?{at}"), None).await?;
    let changed = srv.call("GET", &format!("/api/vcs/status?{at}"), None).await?;
    let mut project = Project::deserialize(&state["data"]).map_err(|e| e.to_string())?;
    let files = changed["data"].as_array().map(Vec::as_slice).unwrap_or_default();
    project.files = files.iter().filter_map(|f| f["file"].as_str().map(str::to_owned)).collect();
    Ok(Some(project))
}

fn start_git(s: &mut App, tx: &mut Tx) {
    tx.instant();
    s.kernel.slots.get_mut(&PUBLISH).state = State::Reading;
    ask(s, |srv, directory| async move { srv.call("POST", &format!("/api/vcs/init?{}", at(&directory)), None).await.map(drop) }, |s, started, _| {
        if let Err(why) = started {
            s.kernel.slots.get_mut(&PUBLISH).failed = Some(why);
        }
        read(s);
    });
}

/// Has the chat's AI write the message from the changes.
fn write(s: &mut App, tx: &mut Tx) {
    let State::Ready(project) = &s.kernel.slots.untracked(&PUBLISH).state else { return };
    let project = project.clone();
    tx.instant();
    let model = s.selection().model.clone();
    let publish = s.kernel.slots.get_mut(&PUBLISH);
    publish.failed = None;
    publish.state = State::Writing(project);
    ask(
        s,
        move |srv, directory| async move {
            let changes = srv.call("GET", &format!("/api/vcs/diff?{}&mode=working&context=1", at(&directory)), None).await?;
            let files = changes["data"].as_array().map(Vec::as_slice).unwrap_or_default();
            let mut diff = String::new();
            for file in files {
                let patch = file["patch"].as_str().unwrap_or_default();
                // Every file gets a share, so one big file doesn't hide the others.
                diff.push_str(file["file"].as_str().unwrap_or_default());
                diff.push('\n');
                diff.extend(patch.chars().take((READ / files.len().max(1)).max(200)));
                diff.push('\n');
                if diff.len() > READ * 2 {
                    break;
                }
            }
            let mut body = json!({ "prompt": format!("Write the Git commit message for these changes. Answer with one line of at most 72 characters that says what changed and nothing else.\n\n{diff}") });
            if !model.id.is_empty() {
                body["model"] = json!({ "providerID": model.provider, "id": model.id });
            }
            // The server reads its models for this after the first ask, and until then has none.
            let mut asks = 1;
            let answer = loop {
                let answer = srv.call_within("POST", "/api/experimental/generate/text", Some(body.clone()), Duration::from_secs(60)).await;
                match answer {
                    Err(why) if asks < MODEL_ASKS && why.contains("not found") => asks += 1,
                    answer => break answer?,
                }
                hittab_kit::async_task::sleep_async(Duration::from_secs(1)).await;
            };
            Ok(answer["data"]["text"].as_str().unwrap_or_default().trim().lines().next().unwrap_or_default().trim_matches(['"', '`']).to_owned())
        },
        |s, written: Result<String, String>, _| {
            let publish = s.kernel.slots.get_mut(&PUBLISH);
            if let State::Writing(project) = &publish.state {
                publish.state = State::Ready(project.clone());
            }
            match written {
                Ok(message) if !message.is_empty() => {
                    let len = publish.message.text.len();
                    publish.message.set_selection(0, len);
                    publish.message.insert(&message);
                }
                Ok(_) => publish.failed = Some(t!("rune.publish.noMessage").to_owned()),
                Err(why) => publish.failed = Some(why),
            }
        },
    );
}

fn send(s: &mut App, way: Way, tx: &mut Tx) {
    let publish = s.kernel.slots.get_mut(&PUBLISH);
    let State::Ready(project) = &publish.state else { return };
    let project = project.clone();
    let message = publish.message.text.trim().to_owned();
    if !project.files.is_empty() && message.is_empty() {
        publish.failed = Some(t!("rune.publish.needMessage").to_owned());
        return tx.focus("publish-message", false);
    }
    tx.instant();
    publish.failed = None;
    publish.state = State::Sending(project);
    let mut body = json!({ "push": way == Way::Push, "pull": way == Way::Pull });
    if !message.is_empty() {
        body["message"] = message.into();
    }
    ask(
        s,
        move |srv, directory| async move { srv.call_within("POST", &format!("/api/experimental/vcs/publish?{}", at(&directory)), Some(body), Duration::from_secs(9 * 60)).await },
        |s, sent, tx| match sent {
            Ok(answer) => done(s, &answer["data"], tx),
            Err(why) => {
                // The commit may be made and only the push refused, so what is left is read again.
                s.kernel.slots.get_mut(&PUBLISH).failed = Some(why);
                read(s);
            }
        },
    );
}

fn done(s: &mut App, answer: &Value, tx: &mut Tx) {
    s.kernel.slots.get_mut(&PUBLISH).message = TextEdit::default();
    close(s, tx);
    let branch = answer["branch"].as_str().unwrap_or_default().to_owned();
    if let Some(page) = answer["pull"].as_str() {
        crate::open_in::open_external(tx, page);
        return crate::status_toast::succeed(s, t!("rune.publish.pulled"), t!("rune.publish.pulled.body"));
    }
    if answer["pushed"].as_bool() == Some(true) {
        return crate::status_toast::succeed(s, t!("rune.publish.pushed"), t!("rune.publish.on", branch = branch));
    }
    crate::status_toast::succeed(s, t!("rune.publish.committed"), t!("rune.publish.on", branch = branch));
}

#[cfg(all(not(target_arch = "wasm32"), feature = "knobs"))]
mod scenes {
    use super::{PUBLISH, Project, State};
    use crate::App;

    fn at(s: &mut App, state: State) {
        s.kernel.slots.get_mut(&PUBLISH).state = state;
    }
    fn project(files: usize, ahead: u64) -> Project {
        let names = ["src/app.ts", "src/menu/open.ts", "README.md", "package.json", "test/menu.test.ts"];
        Project { branch: Some("main".into()), remote: Some("origin".into()), ahead, pull: true, files: names[..files].iter().map(|n| (*n).to_owned()).collect() }
    }

    rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
        ("publish", |s| at(s, State::Ready(project(5, 0)))),
        ("publish-ahead", |s| at(s, State::Ready(project(0, 2)))),
        ("publish-no-git", |s| at(s, State::NoGit)),
        ("publish-failed", |s| {
            at(s, State::Ready(project(2, 1)));
            s.kernel.slots.get_mut(&PUBLISH).failed = Some("fatal: Authentication failed for 'https://example.com/app.git/'".into());
        }),
    ]);
}
