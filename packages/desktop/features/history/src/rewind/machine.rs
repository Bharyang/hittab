//! Thin adapter binding `hittab_runtime::machines::rewind` to [`SavedDraft`].

use super::SavedDraft;

pub use hittab_runtime::machines::rewind::{DOUBT_SECS, TIMEOUT_SECS};

pub type Rollback = hittab_runtime::machines::rewind::Rollback<SavedDraft>;
pub type Operation = hittab_runtime::machines::rewind::Operation<SavedDraft>;
pub type Doubt = hittab_runtime::machines::rewind::Doubt<SavedDraft>;
pub type State = hittab_runtime::machines::rewind::State<SavedDraft>;
pub type SessionRevert = hittab_runtime::machines::rewind::SessionRevert<SavedDraft>;
pub type Event = hittab_runtime::machines::rewind::Event<SavedDraft>;
pub type Effect = hittab_runtime::machines::rewind::Effect<SavedDraft>;
