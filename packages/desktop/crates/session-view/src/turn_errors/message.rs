//! What an error row says when no clearer sentence exists: the provider's own message.

use rune::{El, Span, icon, row, text};

use crate::palette::Pal;
use crate::style::{UI, readable};

/// Desktop's `unwrapErrorMessage`: a provider's JSON error envelope as `type: message`.
pub(super) fn unwrap_error(message: &str) -> String {
    let text = message.strip_prefix("Error:").unwrap_or(message).trim();
    let read = |v: &str| -> Option<serde_json::Value> {
        let first: serde_json::Value = serde_json::from_str(v).ok()?;
        match first.as_str() {
            Some(inner) => serde_json::from_str(inner.trim()).ok(),
            None => Some(first),
        }
    };
    let json = read(text).or_else(|| {
        let (a, b) = (text.find('{')?, text.rfind('}')?);
        (b > a).then(|| read(&text[a..=b])).flatten()
    });
    let Some(env) = json.filter(|j| j.is_object()) else { return message.to_owned() };
    let e = &env["error"];
    let field = |k: &str| e[k].as_str().filter(|x| !x.is_empty());
    match (field("type"), field("message")) {
        (Some(t), Some(m)) => format!("{t}: {m}"),
        (None, Some(m)) => m.to_owned(),
        (Some(t), None) => t.to_owned(),
        _ => field("code")
            .or_else(|| env["message"].as_str())
            .or_else(|| e.as_str())
            .map_or_else(|| message.to_owned(), str::to_owned),
    }
}

/// A message with what's before its first colon in bold, as `SessionErrorMessage` sets it.
pub(super) fn titled(p: &Pal, message: &str) -> El {
    let mut t = text(message.to_owned()).key("message").font(UI).color(p.text);
    if let Some(at) = message.find(':') {
        t = t.spans(vec![Span::new(0, at + 1).weight(530.0)]);
    }
    readable(p, t.wrap().grow(1.0).shrink().min_w(0.0))
}

fn mark(p: &Pal) -> El {
    // On the first line's middle, as `items-start` puts it beside 16 pt lines.
    icon(&rune_theme_opencode::icons::OUTLINE_HEXAGONAL_WARNING, 16.0).key("mark").color(p.danger)
}

/// The warning mark with what went wrong beside it; `label` is what a screen reader says.
pub(super) fn error_row(p: &Pal, label: &str, what: El) -> El {
    row().key("error").w_full().gap(8.0).role("alert").label(label.to_owned()).child(mark(p)).child(what)
}
