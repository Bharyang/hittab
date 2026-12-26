//! Hands what is wrong with the request in view to the AI: the failed checks with the end of their
//! logs, and the reviewers' comments. It is written into the chat box for the person to read and send.

use hittab_i18n::t;
use rune::Tx;

use super::{Detail, Standing, Step, ask, at, close, in_view, read};
use crate::App;

/// How many failed checks' logs are read, and how much of the end of each.
const LOGS: usize = 2;
const LOG: usize = 3_000;
/// How many comments are passed on, the newest ones, and how much of each.
const COMMENTS: usize = 12;
const COMMENT: usize = 600;

#[derive(serde::Deserialize)]
struct Log {
    text: String,
}

/// Whether there is something to fix.
pub(super) fn wanted(detail: &Detail) -> bool {
    detail.pull.state != "merged"
        && detail.pull.state != "closed"
        && (detail.blocked.as_deref() == Some("conflicts") || detail.checks.iter().any(|check| check.state == Standing::Failed) || !detail.comments.is_empty())
}

/// The last `most` characters of `text`.
fn end(text: &str, most: usize) -> &str {
    text.char_indices().rev().nth(most.saturating_sub(1)).map_or(text, |(at, _)| &text[at..])
}

pub(super) fn start(s: &mut App, tx: &mut Tx) {
    let Some(open) = in_view(s) else { return };
    if open.step != Step::Looking {
        return;
    }
    tx.instant();
    open.step = Step::Sending;
    let detail = open.detail.clone();
    ask(
        s,
        move |srv, directory| async move {
            let mut logs = Vec::new();
            for check in detail.checks.iter().filter(|check| check.state == Standing::Failed) {
                // Without its log a check is still named, and the AI can look for the reason itself.
                let log = match check.job {
                    Some(job) if logs.len() < LOGS => read::<Log>(&srv, &at(&format!("/log/{job}"), &directory)).await.ok(),
                    _ => None,
                };
                logs.push((check.name.clone(), log.map(|log| log.text)));
            }
            words(&detail, &logs)
        },
        |s, words, tx| {
            close(s, tx);
            crate::shell::menus::add_menu::extra::start_text(s, &words, tx);
        },
    );
}

fn words(detail: &Detail, checks: &[(String, Option<String>)]) -> String {
    let pull = &detail.pull;
    let mut words = t!("rune.pulls.fix.ask", number = pull.number, title = pull.title, branch = pull.branch);
    words.push('\n');
    words.push_str(&pull.url);
    if detail.blocked.as_deref() == Some("conflicts") {
        words.push_str("\n\n");
        words.push_str(&t!("rune.pulls.fix.conflicts", base = pull.base));
    }
    if !checks.is_empty() || !detail.comments.is_empty() {
        // Anyone can comment on a public project, so the AI is told what these are.
        words.push_str("\n\n");
        words.push_str(t!("rune.pulls.fix.others"));
    }
    for (name, log) in checks {
        words.push_str("\n\n");
        words.push_str(&t!("rune.pulls.fix.check", name = name));
        if let Some(log) = log {
            words.push_str("\n~~~~\n");
            words.push_str(end(log, LOG));
            words.push_str("\n~~~~");
        }
    }
    for comment in &detail.comments[detail.comments.len().saturating_sub(COMMENTS)..] {
        if comment.body.trim().is_empty() {
            continue;
        }
        let place = comment.file.as_ref().map(|file| comment.line.map_or_else(|| file.clone(), |line| format!("{file}:{line}")));
        words.push_str("\n\n");
        words.push_str(&comment.author);
        if let Some(place) = place {
            words.push_str(" (");
            words.push_str(&place);
            words.push(')');
        }
        words.push_str(":\n");
        words.extend(comment.body.trim().chars().take(COMMENT));
    }
    words.push_str("\n\n");
    words
}
