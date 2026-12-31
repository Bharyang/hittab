//! Named `--scene` fixtures for the queued-prompt composer dock (`queue*`).

use hittab_kit::model::{
    Assistant, CommentOrigin, Delivery, DiffSide, FileComment, InboxItem, Message, NoteComment,
    Notice, NoticeKind, Part, PromptComment, Quote, ToolPayload, ToolStatus, parse_inbox_item,
};
use serde_json::{Value, json};

use crate::App;

/// The `queue*` scenes: the open session busy with `n` prompts queued, over the question dock
/// when `ask`.
pub(super) fn scene(s: &mut App, n: usize, ask: bool) {
    crate::scenes::busy_scene(s);
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    let words = ["Then write up what changed in the PR description", "And keep the retry budget as it is", "Bump the version and tag it"];
    for k in 0..n {
        let item = InboxItem { id: format!("msg_zzqueued{k}"), text: words[k % words.len()].into(), delivery: Delivery::Queue, files: Vec::new() };
        s.inboxes.entry(id.clone()).or_default().upsert(item);
    }
    if ask {
        let q = s.fixture_run.fixture["question"].clone();
        s.apply_event("form.created", &q);
    }
}

/// The `paused*` scenes: the person stopped the open session's work.
fn paused_scene(s: &mut App) {
    crate::scenes::busy_scene(s);
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    let Some(step) = s.transcripts.get(&id).and_then(|t| t.messages.last()).map(|m| m.id().to_owned()) else { return };
    s.running.remove(&id);
    s.apply_event("session.step.failed", &json!({ "sessionID": &id, "assistantMessageID": step, "error": { "type": "aborted", "message": "Step interrupted" } }));
}

/// The `goal*` scenes: the open session follows a goal, with `n` prompts queued. A `waiting` goal is
/// active, and tries again soon because the AI service failed. It and a paused one have no run.
fn goal_scene(s: &mut App, n: usize, status: &str) {
    if status == "active" {
        scene(s, n, false);
    } else {
        crate::scenes::open_settled(s);
    }
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    let now = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0.0, |d| d.as_secs_f64() * 1000.0);
    let goal = json!({
        "sessionID": id,
        "goal": {
            "id": "goal",
            "objective": "Build the shop: customers can log in, pay by card and get a receipt by email",
            "status": if status == "waiting" { "active" } else { status },
            "retryAt": (status == "waiting").then_some(now + 4.5 * 60_000.0),
            "reason": "Customers can't pay yet.",
            "finished": ["Customers can sign up and log in", "The menu works on phones"],
            "left": ["Customers can pay by card", "Receipts go out by email"],
            "createdAt": now - 23.0 * 60_000.0,
            "updatedAt": now,
        },
    });
    // Its plugin starts after the first frame.
    *s.fixture_run.playback = [(1.0, "rpc.hittab.goal.changed".into(), goal.clone()), (3.0, "rpc.hittab.goal.changed".into(), goal)].into();
}

/// The `goal-round*` scenes: between two rounds of a goal, the chat says what is done and what is still to do.
fn round_scene(s: &mut App, report: &str) {
    goal_scene(s, 0, "active");
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    let now = *s.now_ms;
    let step = |id: &str, began: i64, completed: Option<i64>, words: &str, tool: (&str, &str, ToolStatus)| {
        let (call, title, status) = tool;
        let payload = ToolPayload::new("shell", json!({ "command": "npm test", "description": title }), json!({}));
        let parts = vec![Part::Text { text: words.into() }, Part::tool(call.to_owned(), "shell", status, Vec::new(), payload)];
        Message::Assistant(Assistant { id: id.into(), created: now - began, completed: completed.map(|ago| now - ago).into(), parts: parts.into(), ..Default::default() })
    };
    if let Some(t) = s.transcripts.get_mut(&id) {
        t.messages = vec![
            Message::User { id: "msg_zzround0".into(), text: "Add a goal to build my shop, so customers can log in, pay by card and get a receipt".to_owned().into() },
            step("msg_zzround1", 900_000, Some(200_000), "People can make an account and log in now, and the menu fits on a phone.", ("call_scene_round0", "Checking the menu", ToolStatus::Completed)),
        ];
    }
    let said = json!({ "sessionID": &id, "eventID": "evt_zzround2", "text": "Go on.", "description": report, "metadata": { "source": "goal", "goalID": "goal" } });
    s.apply_event("session.synthetic", &said);
    if let Some(t) = s.transcripts.get_mut(&id) {
        t.messages.push(step("msg_zzround3", 90_000, None, "I'm adding the page where customers pay with their card.", ("call_scene_round1", "Trying a payment", ToolStatus::Running)));
    }
}

/// The `todos*` scenes: the agent at work with a task list, which must not show when it is from
/// before the prompt that began the current work (`old`).
fn todos_scene(s: &mut App, old: bool) {
    crate::scenes::busy_scene(s);
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    let Some(t) = s.transcripts.get_mut(&id) else { return };
    let input = json!({ "todos": [
        { "content": "Customers can log in", "status": "completed" },
        { "content": "Customers can pay by card", "status": "in_progress" },
        { "content": "Receipts go out by email", "status": "pending" },
    ] });
    let call = Part::tool("call_scene_todos", "todowrite", ToolStatus::Completed, Vec::new(), ToolPayload::new("todowrite", input, json!({})));
    t.messages.push(Message::Assistant(Assistant { id: "msg_zztodos0".into(), completed: None.into(), parts: vec![call].into(), ..Default::default() }));
    if old {
        t.messages.push(Message::Notice(Notice { id: "msg_zztodos1".into(), kind: NoticeKind::Idle(None) }));
        t.messages.push(Message::User { id: "msg_zztodos2".into(), text: "Add a goal to build the admin menu".to_owned().into() });
    }
}

/// The `steps*` scenes: a short job from its prompt on, its step list in the chat. The first
/// `done` of `steps` are finished; with all of them the job has ended.
fn steps_scene(s: &mut App, steps: &[&str], done: usize, open: bool) {
    crate::scenes::open_settled(s);
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    let ended = done == steps.len();
    let now = *s.now_ms;
    let list = |done: usize| {
        let todos: Vec<_> = steps.iter().enumerate().map(|(k, step)| {
            let status = if k < done { "completed" } else if k == done { "in_progress" } else { "pending" };
            json!({ "content": step, "status": status })
        }).collect();
        let intro = (done == 0).then_some("I'm building the bakery's shop, from the menu to paying by card.");
        json!({ "intro": intro, "todos": todos })
    };
    let call = |call: &str, tool: &str, status: ToolStatus, input: Value, metadata: Value| {
        Part::tool(call.to_owned(), tool, status, Vec::new(), ToolPayload::new(tool, input, metadata))
    };
    let wrote = |file: &str, lines: usize| {
        let patch = format!("--- {file}\n+++ {file}\n@@ -0,0 +1,{lines} @@\n{}", "+<p>Bread</p>\n".repeat(lines));
        json!({ "files": [{ "file": file, "patch": patch, "additions": lines, "deletions": 0, "status": "added" }] })
    };
    let step = |id: &str, began: i64, completed: Option<i64>, parts: Vec<Part>| {
        Message::Assistant(Assistant { id: id.into(), created: now - began, completed: completed.map(|ago| now - ago).into(), parts: parts.into(), ..Default::default() })
    };
    let words = |text: &str| Part::Text { text: text.into() };
    let mut messages = vec![
        Message::User { id: "msg_zzsteps0".into(), text: "Make a simple online shop for my bakery".to_owned().into() },
        step("msg_zzsteps1", 184_000, Some(96_000), vec![
            words("I'll build it in small parts, so you can look at each one as it's ready. The menu comes first."),
            call("call_scene_steps0", "todowrite", ToolStatus::Completed, list(0), json!({})),
            call("call_scene_steps1", "write", ToolStatus::Completed, json!({ "filePath": "menu.html" }), wrote("menu.html", 84)),
            call("call_scene_steps2", "write", ToolStatus::Completed, json!({ "filePath": "menu.css" }), wrote("menu.css", 35)),
            call("call_scene_steps3", "shell", ToolStatus::Completed, json!({ "command": "npm test", "description": "Checking the menu" }), json!({ "exit": 0 })),
        ]),
        step("msg_zzsteps2", 95_000, ended.then_some(12_000), vec![
            words("The menu is ready, and it works on phones too. Next is the basket, so people can pick what they want."),
            call("call_scene_steps4", "todowrite", ToolStatus::Completed, list(done), json!({})),
            call("call_scene_steps5", "shell", if ended { ToolStatus::Completed } else { ToolStatus::Running }, json!({ "command": "npm test", "description": "Checking that the basket adds up" }), json!({})),
        ]),
    ];
    if ended {
        messages.push(step("msg_zzsteps3", 11_000, Some(2_000), vec![words("Your shop is ready. People can look at the menu, fill a basket and pay by card, and the receipt goes to their email.\n\nTo go live, add your own card details under Payments.")]));
        messages.push(Message::Notice(Notice { id: "msg_zzsteps4".into(), kind: NoticeKind::Idle(None) }));
    } else {
        s.running.insert(id.clone());
    }
    if let Some(t) = s.transcripts.get_mut(&id) {
        t.messages = messages;
    }
    s.apply_event("session.renamed", &json!({ "sessionID": &id, "title": "Online shop for my bakery" }));
    if open {
        session_view::disclosure::set_open(s, "steps-msg_zzsteps0:done", true);
    }
}

/// The `steps-thinking*` and `steps-browser` scenes: the same job, with `now` as what the agent does
/// at this moment, right after its words or after some `work`.
fn now_scene(s: &mut App, work: bool, now: Part) {
    steps_scene(s, SHOP, 2, false);
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    let Some(Message::Assistant(a)) = s.transcripts.get_mut(&id).and_then(|t| t.messages.last_mut()) else { return };
    let last = a.parts.len() - 1;
    if !work {
        a.parts.set(last, now);
        return;
    }
    a.parts.set(last, Part::tool("call_scene_steps5".to_owned(), "write", ToolStatus::Completed, Vec::new(), ToolPayload::new("write", json!({ "filePath": "basket.html" }), json!({}))));
    a.parts.push(now);
}

fn thinking_scene(s: &mut App, work: bool) {
    let text = "**Keeping the basket when someone leaves**\n\nPeople close the page and come back later, so the basket has to stay.";
    let started = *s.now_ms - 9_000;
    now_scene(s, work, Part::Reasoning { text: text.into(), started, completed: None.into() });
}

/// The `thinking*` scenes: the same job without a step list, its thought closed or `open`.
fn unlisted_scene(s: &mut App, work: bool, open: bool) {
    thinking_scene(s, work);
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    let Some(t) = s.transcripts.get_mut(&id) else { return };
    for m in &mut t.messages {
        if let Message::Assistant(a) = m {
            a.parts = std::mem::take(&mut a.parts).into_iter().filter(|p| !matches!(p, Part::Tool(t) if t.name.as_str() == "todowrite")).collect();
        }
    }
    if open {
        session_view::disclosure::set_open(s, "r-msg_zzsteps2-0", true);
    }
}

fn browser_scene(s: &mut App) {
    let input = json!({ "url": "http://localhost:5173/basket" });
    now_scene(s, true, Part::tool("call_scene_browser".to_owned(), "browser_tabs_open", ToolStatus::Running, Vec::new(), ToolPayload::new("browser_tabs_open", input, json!({}))));
}

const SHOP: &[&str] = &[
    "Set up the pages and the look",
    "Show the menu, with a photo of everything for sale",
    "Let people fill a basket and change their mind before they pay",
    "Take payments by card",
    "Send the receipt by email",
    "Check it all on a phone",
];
const LONG: &[&str] = &[
    "Set up the pages", "Pick the colours", "Show the menu", "Add photos", "Let people fill a basket", "Work out the total",
    "Take payments by card", "Send the receipt by email", "List the orders for the bakery", "Check it on a phone", "Write a short guide", "Put it online",
];

/// The `shells*` scenes: two commands run in the background, which must not bring up the activity
/// pill unless its list was opened (`open`).
fn shells_scene(s: &mut App, open: bool) {
    crate::scenes::busy_scene(s);
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    let started = *s.now_ms - 95_000;
    let created = ["npm run dev", "npm test"].iter().enumerate().map(|(k, command)| {
        json!({ "info": { "id": format!("sh_scene_{k}"), "status": "running", "command": command, "metadata": { "sessionID": &id }, "time": { "started": started } } })
    });
    if open {
        created.for_each(|data| {
            crate::subagents::shells::event(s, "shell.created", &data);
        });
        crate::subagents::shells::set_open(s, true);
        return;
    }
    *s.fixture_run.playback = created.map(|data| (1.0, "shell.created".into(), data)).collect();
}

/// `queue-quotes` and `queue-quotes-more`: queued rows with the quote, note and file-comment
/// previews a live queue shows, plus their remaining quotes, comments and attachments.
fn quotes_scene(s: &mut App, more: bool) {
    crate::scenes::busy_scene(s);
    let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
    seed_quotes(s, &id);
    if more {
        seed_more_quotes(s, &id);
    }
}

/// Four rows that fit the queue without scrolling: a long quote with a short comment, a browser
/// note with a long title, a deletion-only file comment with a second file comment, and a long
/// comment on a short quote with an extra quote and a path attachment.
pub(super) fn seed_quotes(s: &mut App, session: &str) {
    let rows = [
        inbox_row(
            "msg_zzquotes0",
            "",
            vec![Quote {
                text: "more hex capture stuff, live in dev (labs > screenshots + labs > screen recording, mostly macOS):\n- capture region with crosshair, window picker, and full display\n- save straight to clipboard or temp folder with instant preview\n- quick annotate toolbar with arrows, blur, and text before sharing"
                    .into(),
                comment: Some("it breaks on display 2".into()),
                source: None,
            }
            .into()],
            json!([]),
        ),
        inbox_row(
            "msg_zzquotes1",
            "",
            vec![NoteComment {
                origin: "browser".into(),
                label: "Page note".into(),
                title: Some(
                    "Hex Capture · Unified Settings Specification & Cross-Platform Backend Matrix — HitTab Console (v4)"
                        .into(),
                ),
                subtitle: Some("http://localhost:3000/settings".into()),
                icon: Some("globe".into()),
                subject: "page `Hex Capture · Unified Settings Specification & Cross-Platform Backend Matrix — HitTab Console (v4)`".into(),
                comment: "skip the Linux section".into(),
                ..Default::default()
            }
            .into()],
            json!([]),
        ),
        inbox_row(
            "msg_zzquotes2",
            "",
            vec![
                FileComment {
                    path: "packages/desktop/features/inbox/src/queue/view/row/parts.rs".into(),
                    lines: Some((66, 102)),
                    side: Some(DiffSide::Deletions),
                    end_side: None,
                    comment: "drop hardcoded min_w here".into(),
                    preview: None,
                    origin: Some(CommentOrigin::Review),
                    id: None,
                }
                .into(),
                FileComment {
                    path: "packages/desktop/apps/desktop/src/session/inbox/queue/story.rs".into(),
                    lines: None,
                    side: None,
                    end_side: None,
                    comment: "cover this in the story too".into(),
                    preview: None,
                    origin: Some(CommentOrigin::File),
                    id: None,
                }
                .into(),
            ],
            json!([]),
        ),
        inbox_row(
            "msg_zzquotes3",
            "",
            vec![
                Quote {
                    text: "mostly macOS".into(),
                    comment: Some(
                        "change this copy to mention that Windows works via Desktop Duplication and Wayland capture is still behind the flag"
                            .into(),
                    ),
                    source: None,
                }
                .into(),
                Quote {
                    text: "quick annotate toolbar with arrows, blur, and text".into(),
                    comment: None,
                    source: None,
                }
                .into(),
            ],
            json!([{ "path": "packages/desktop/features/inbox/src/queue/view/row/parts.rs", "name": "parts.rs", "mime": "text/rust" }]),
        ),
    ];
    for raw in &rows {
        upsert_quote(s, session, raw);
    }
}

/// Three more rows that push the queue into scrolling: a long quote with a one-word comment, a
/// quote without a comment, and a quote and comment both long.
pub(super) fn seed_more_quotes(s: &mut App, session: &str) {
    let rows = [
        inbox_row(
            "msg_zzquotes4",
            "",
            vec![Quote {
                text: "The queue row should keep its preview when a prompt has both a quote and a comment, and its counts should shrink before the quoted text truncates"
                    .into(),
                comment: Some("why?".into()),
                source: None,
            }
            .into()],
            json!([]),
        ),
        inbox_row(
            "msg_zzquotes5",
            "",
            vec![Quote { text: "Keep the retry budget as it is".into(), comment: None, source: None }.into()],
            json!([]),
        ),
        inbox_row(
            "msg_zzquotes6",
            "",
            vec![Quote {
                text: "A quoted range can span several paragraphs of a long assistant reply, including a bullet list, a code block and a closing line that together run well past the width of a single queue row"
                    .into(),
                comment: Some(
                    "Rewrite this to describe the shared row instead of repeating every capture mode, and keep it short enough to scan in the queue"
                        .into(),
                ),
                source: None,
            }
            .into()],
            json!([]),
        ),
    ];
    for raw in &rows {
        upsert_quote(s, session, raw);
    }
}

fn inbox_row(id: &str, display: &str, comments: Vec<PromptComment>, attachments: Value) -> Value {
    let text = hittab_kit::quote::model_text(display, &comments);
    let comments: Vec<Value> = comments.iter().map(PromptComment::json).collect();
    json!({
        "id": id,
        "type": "user",
        "delivery": "queue",
        "payload": {
            "text": text,
            "metadata": {
                "displayText": display,
                "comments": comments,
                "attachments": attachments,
            },
        },
    })
}

fn upsert_quote(s: &mut App, session: &str, raw: &Value) {
    let Some(item) = parse_inbox_item(raw) else { return };
    s.inboxes.entry(session.to_owned()).or_default().upsert(item);
}

rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
    // Busy with prompts queued above the composer or above the question dock;
    // `queue-question-morph` answers the question at 1.5 s and asks again at 2.5 s.
    ("queue", |s| scene(s, 1, false)),
    ("queue-3", |s| scene(s, 3, false)),
    // The goal's bar over the composer, under two waiting prompts, and paused.
    ("goal", |s| goal_scene(s, 0, "active")),
    ("goal-queue", |s| goal_scene(s, 2, "active")),
    ("goal-paused", |s| goal_scene(s, 0, "paused")),
    ("goal-waiting", |s| goal_scene(s, 0, "waiting")),
    // A stopped chat's sleeping cat, and its Send again once there are words.
    ("paused", paused_scene),
    // It goes on after two seconds, with no new prompt and before the AI's first answer. It moves
    // as with a graphics card, so that a film shows how the words change.
    ("paused-again", |s| {
        paused_scene(s);
        let crate::Route::Session { id, .. } = (*s.route).clone() else { return };
        *s.fixture_run.playback = [(2.0, "session.execution.started".into(), json!({ "sessionID": id }))].into();
        s.settings.smooth_timeline = Some(true);
    }),
    ("paused-typing", |s| {
        paused_scene(s);
        s.composer.insert("Make the buttons bigger too");
    }),
    ("goal-round", |s| round_scene(s, "Done so far\n✓ Customers can log in\n✓ The menu works on phones\nStill to do\n○ Customers can pay by card\n○ Receipts go out by email\nCarrying on.")),
    ("goal-round-long", |s| {
        let done = "✓ Customers can make an account, log in and change their password when they forget it\n✓ The menu works on phones\n✓ People can fill a basket\n✓ and 3 more";
        round_scene(s, &format!("Added to the goal: show the opening hours on every page, and close the shop on public holidays\nDone so far\n{done}\nStill to do\n○ Customers can pay by card\nCarrying on."));
    }),
    ("todos", |s| todos_scene(s, false)),
    ("todos-old", |s| todos_scene(s, true)),
    // A job's steps in the chat: at work, on a long list, then done, closed and opened again.
    ("steps", |s| steps_scene(s, SHOP, 2, false)),
    ("steps-thinking", |s| thinking_scene(s, true)),
    ("steps-thinking-first", |s| thinking_scene(s, false)),
    ("thinking", |s| unlisted_scene(s, true, false)),
    ("thinking-first", |s| unlisted_scene(s, false, false)),
    ("thinking-open", |s| unlisted_scene(s, false, true)),
    ("steps-browser", browser_scene),
    ("steps-long", |s| steps_scene(s, LONG, 6, false)),
    // The same while other windows cover HitTab, where nothing in the chat moves.
    ("steps-covered", |s| {
        use crate::plugin_host::services::app_meta::{VisibilityEvent, step_visibility};
        steps_scene(s, LONG, 6, false);
        step_visibility(s, VisibilityEvent::OsShown(false));
    }),
    ("steps-done", |s| steps_scene(s, SHOP, SHOP.len(), false)),
    ("steps-done-open", |s| steps_scene(s, SHOP, SHOP.len(), true)),
    ("shells", |s| shells_scene(s, false)),
    ("shells-open", |s| shells_scene(s, true)),
    // Queued rows carrying quote, browser note and file-comment previews and their counts;
    // `queue-quotes` keeps the four main cases in view, `queue-quotes-more` adds three scrolling rows.
    ("queue-quotes", |s| quotes_scene(s, false)),
    ("queue-quotes-more", |s| quotes_scene(s, true)),
    // SCALE's queue sizes (harness/scale `queued_prompts`): a long queue over the composer.
    ("queue-5", |s| scene(s, 5, false)),
    ("queue-25", |s| scene(s, 25, false)),
    ("queue-50", |s| scene(s, 50, false)),
    ("queue-question", |s| scene(s, 1, true)),
    ("queue-question-3", |s| scene(s, 3, true)),
    ("queue-question-morph", |s| {
        scene(s, 1, true);
        let q = s.fixture_run.fixture["question"].clone();
        let replied = serde_json::json!({ "id": q["id"], "sessionID": q["sessionID"] });
        *s.fixture_run.playback = [(1.5, "form.replied".into(), replied), (2.5, "form.created".into(), q)].into();
    }),
]);
