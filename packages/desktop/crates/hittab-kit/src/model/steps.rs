//! The agent's step list. The `todowrite` tool keeps no server state, so the list is the input of
//! the run's latest finished call, and what it says it is about to do is the newest call's that
//! said so (it says so once, with a new list).

use serde_json::Value;

use super::{Message, Part, ToolPart, ToolStatus};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum TodoStatus {
    Pending,
    InProgress,
    Completed,
    Cancelled,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Todo {
    pub content: String,
    pub status: TodoStatus,
}

impl Todo {
    pub fn finished(&self) -> bool {
        matches!(self.status, TodoStatus::Completed | TodoStatus::Cancelled)
    }
}

/// The latest completed `todowrite` call among `messages[from..]`: its message index and tool
/// part, without decompressing or materializing `tool.payload.input()`.
pub fn latest_plan_tool(messages: &[Message], from: usize) -> Option<(usize, &ToolPart)> {
    plan_tools(messages, from).next()
}

/// The steps in a `todowrite` call's input.
pub fn plan_steps(input: &Value) -> Vec<Todo> {
    let Some(items) = input["todos"].as_array() else { return Vec::new() };
    items
        .iter()
        .filter_map(|item| {
            let content = item["content"].as_str().filter(|c| !c.is_empty())?;
            let status = match item["status"].as_str() {
                Some("in_progress") => TodoStatus::InProgress,
                Some("completed") => TodoStatus::Completed,
                Some("cancelled") => TodoStatus::Cancelled,
                _ => TodoStatus::Pending,
            };
            Some(Todo { content: content.to_owned(), status })
        })
        .collect()
}

/// What the agent last said it is about to do, among the `todowrite` calls in `messages[from..]`.
pub fn plan_intro(messages: &[Message], from: usize) -> Option<String> {
    plan_tools(messages, from).find_map(|(_, tool)| {
        let input = tool.payload.input();
        let intro = input["intro"].as_str()?.trim();
        (!intro.is_empty()).then(|| intro.to_owned())
    })
}

/// The todo the agent is on: the one in progress, else the next pending one, else the last
/// finished one.
pub fn current_todo(todos: &[Todo]) -> Option<&Todo> {
    todos
        .iter()
        .find(|t| t.status == TodoStatus::InProgress)
        .or_else(|| todos.iter().find(|t| t.status == TodoStatus::Pending))
        .or_else(|| todos.iter().rev().find(|t| t.status == TodoStatus::Completed))
        .or(todos.first())
}

/// The completed `todowrite` calls among `messages[from..]`, newest first.
fn plan_tools(messages: &[Message], from: usize) -> impl Iterator<Item = (usize, &ToolPart)> {
    let calls = messages.get(from..).unwrap_or_default().iter().enumerate().rev();
    calls.flat_map(move |(offset, message)| {
        let parts: &[Part] = match message {
            Message::Assistant(a) => &a.parts,
            _ => &[],
        };
        parts.iter().rev().filter_map(move |part| match part {
            Part::Tool(t) if t.status == ToolStatus::Completed && t.name == "todowrite" => Some((from + offset, &**t)),
            _ => None,
        })
    })
}
