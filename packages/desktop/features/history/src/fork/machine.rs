//! Thin adapter binding `hittab_runtime::machines::fork` to [`crate::rewind::SavedDraft`].

use crate::rewind::SavedDraft;

pub use hittab_runtime::machines::fork::{Surface, TIMEOUT_SECS, Target};

pub type Boundary = hittab_runtime::machines::fork::Boundary<SavedDraft>;
pub type State = hittab_runtime::machines::fork::State<SavedDraft>;
pub type Fork = hittab_runtime::machines::fork::Fork<SavedDraft>;
pub type Event = hittab_runtime::machines::fork::Event<SavedDraft>;
pub type Effect = hittab_runtime::machines::fork::Effect<SavedDraft>;
