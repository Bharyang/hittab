//! Runs one of the open project's own commands with one press: its package scripts, or what its
//! language's tools always offer. Opens from the chat's header and the command palette.

mod view;

use hittab_kernel::Slot;
use hittab_kit::client::Server;
use hittab_kit::persistent_pty::TerminalCreate;
use hittab_search::query::percent_encode;
use rune::Tx;
use serde_json::Value;

use crate::App;
use crate::jobs::Apply;

pub(crate) use view::{header_button, view};

pub(crate) const OVERLAY_ID: &str = "dialog.run";
/// The biggest `package.json` that is read.
const LARGEST: u64 = 1_000_000;

pub(crate) static RUN: Slot<Run> = Slot::new();

#[derive(Default)]
pub(crate) struct Run {
    pub state: State,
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
    Ready(Vec<Task>),
    Failed(String),
}

#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Task {
    /// What the person presses, such as `dev`.
    pub name: String,
    /// What the terminal runs, such as `npm run dev`.
    pub command: String,
    /// What the project says that does.
    pub detail: String,
}

impl Task {
    fn plain(name: &str, command: &str) -> Self {
        Task { name: name.to_owned(), command: command.to_owned(), detail: command.to_owned() }
    }
}

pub(crate) fn is_open(s: &App) -> bool {
    s.kernel.slots.get(&RUN).state != State::Closed
}

/// A command needs a chat, whose terminals it joins.
pub(crate) fn can_open(s: &App) -> bool {
    s.in_root_session() && crate::publish::can_open(s)
}

pub(crate) fn open(s: &mut App, tx: &mut Tx) {
    let Some(directory) = crate::connect::ConnectHost::agent_directory_ref(s).map(|d| d.into_owned()) else { return };
    tx.instant();
    let run = s.kernel.slots.get_mut(&RUN);
    run.directory.clone_from(&directory);
    run.state = State::Reading;
    run.attempt += 1;
    let attempt = run.attempt;
    s.job_async(move |srv| async move {
        let found = look(&srv, &directory).await;
        Box::new(move |s: &mut App, tx: &mut Tx| {
            let run = s.kernel.slots.get_mut(&RUN);
            if run.attempt == attempt {
                tx.instant();
                run.state = found.map_or_else(State::Failed, State::Ready);
            }
        }) as Apply
    });
}

pub(crate) fn close(s: &mut App, tx: &mut Tx) {
    tx.instant();
    let run = s.kernel.slots.get_mut(&RUN);
    run.state = State::Closed;
    run.attempt += 1;
    hittab_kernel::AppOverlays::on_overlay_closed(s, OVERLAY_ID);
}

async fn look(srv: &Server, directory: &str) -> Result<Vec<Task>, String> {
    let at = format!("location%5Bdirectory%5D={}", percent_encode(directory));
    let listed = srv.call("GET", &format!("/api/fs/list?{at}"), None).await?;
    let names: Vec<String> = listed["data"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|entry| entry["path"].as_str())
        .filter_map(|path| path.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next())
        .map(str::to_owned)
        .collect();
    let package = if names.iter().any(|name| name == "package.json") {
        let read = srv.get_bytes_with_limit(&format!("/api/fs/read/package.json?{at}"), LARGEST).await.map_err(|e| e.to_string())?;
        serde_json::from_slice(&read).unwrap_or_default()
    } else {
        Value::Null
    };
    Ok(tasks(&names, &package))
}

/// The commands a project with these files offers, the ones to start with first.
fn tasks(files: &[String], package: &Value) -> Vec<Task> {
    let has = |name: &str| files.iter().any(|file| file == name);
    let mut tasks = Vec::new();
    if package.is_object() {
        let tool = if has("bun.lock") || has("bun.lockb") {
            "bun"
        } else if has("pnpm-lock.yaml") {
            "pnpm"
        } else if has("yarn.lock") {
            "yarn"
        } else {
            "npm"
        };
        if !has("node_modules") {
            tasks.push(Task::plain("install", &format!("{tool} install")));
        }
        let mut scripts: Vec<Task> = package["scripts"]
            .as_object()
            .into_iter()
            .flatten()
            // The name becomes part of a command line, so only names that can't mean more than a name.
            .filter(|(name, _)| !name.starts_with('-') && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_:.".contains(c)))
            .map(|(name, does)| Task { name: name.clone(), command: format!("{tool} run {name}"), detail: does.as_str().unwrap_or_default().to_owned() })
            .collect();
        scripts.sort_by_key(|task| ["dev", "start", "build", "test"].iter().position(|first| *first == task.name).unwrap_or(4));
        tasks.extend(scripts);
    }
    if has("Cargo.toml") {
        tasks.extend(["run", "build", "test"].map(|name| Task::plain(name, &format!("cargo {name}"))));
    }
    if has("go.mod") {
        tasks.extend([Task::plain("run", "go run ."), Task::plain("test", "go test ./...")]);
    }
    if has("docker-compose.yml") || has("compose.yaml") || has("compose.yml") {
        tasks.push(Task::plain("docker", "docker compose up"));
    }
    tasks
}

/// Opens a terminal in the chat that runs the command and stays open afterwards.
fn start(s: &mut App, task: &Task, tx: &mut Tx) {
    let Some(session) = s.active_session_id().map(str::to_owned) else { return };
    let directory = s.kernel.slots.untracked(&RUN).directory.clone();
    close(s, tx);
    let Task { name, command, .. } = task.clone();
    s.job_async(move |srv| async move {
        let (shell, args) = if cfg!(windows) && srv.is_local() {
            ("cmd.exe", vec!["/k".to_owned(), command])
        } else {
            ("sh", vec!["-lc".to_owned(), format!("{command}; exec \"${{SHELL:-sh}}\" -i")])
        };
        let create = TerminalCreate::new(name).cwd(Some(directory)).command(Some(shell.to_owned()), args);
        let started = srv.terminal_create(&session, &create).await;
        Box::new(move |s: &mut App, tx: &mut Tx| match started {
            Ok(info) => {
                let key = hittab_feature_terminal_surface::panel_key(&info.id);
                s.adopt_terminal(&session, info);
                if s.active_session_id() == Some(session.as_str()) {
                    s.show_pane_tab(tx, |s| s.show_side_tab(&session, &key, None));
                }
            }
            Err(why) => crate::status_toast::say(s, hittab_i18n::t!("rune.run.failed"), why.to_string()),
        }) as Apply
    });
}

#[cfg(test)]
mod tests {
    use super::tasks;
    use serde_json::{Value, json};

    fn commands(files: &[&str], package: &Value) -> Vec<String> {
        tasks(&files.iter().map(|f| (*f).to_owned()).collect::<Vec<_>>(), package).into_iter().map(|t| t.command).collect()
    }

    #[test]
    fn a_package_offers_its_scripts_with_the_tool_it_uses() {
        let package = json!({ "scripts": { "lint": "eslint .", "test": "vitest", "dev": "vite", "bad; rm": "x", "--flag": "x" } });
        assert_eq!(commands(&["package.json", "pnpm-lock.yaml"], &package), ["pnpm install", "pnpm run dev", "pnpm run test", "pnpm run lint"]);
        assert_eq!(commands(&["package.json", "node_modules"], &package)[0], "npm run dev");
    }

    #[test]
    fn other_projects_offer_their_tools() {
        assert_eq!(commands(&["Cargo.toml"], &Value::Null), ["cargo run", "cargo build", "cargo test"]);
        assert!(commands(&["README.md"], &Value::Null).is_empty());
    }
}

#[cfg(feature = "knobs")]
mod scenes {
    use super::{RUN, State, tasks};
    use crate::App;

    fn at(s: &mut App, state: State) {
        s.kernel.slots.get_mut(&RUN).state = state;
    }

    rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
        ("run", |s| {
            let package = serde_json::json!({ "scripts": { "dev": "vite --host", "build": "tsc -b && vite build", "test": "vitest run", "lint": "eslint . --max-warnings 0" } });
            at(s, State::Ready(tasks(&["package.json".to_owned()], &package)));
        }),
        ("run-empty", |s| at(s, State::Ready(Vec::new()))),
    ]);
}
