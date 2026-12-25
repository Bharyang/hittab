//! The card shown when the try without an account ends in the middle of a chat: sign in or connect
//! another AI, then carry on with the same task.

use hittab_i18n::t;
use rune::Tx;

use crate::App;
use crate::pickers::PickerHost as _;

use super::{Event, dispatch};

/// The type HitTab's server gives the refusal.
pub(super) const ENDED: &str = "TrialEndedError";

/// Whether there is an AI to carry on with.
pub(super) fn ready(s: &App) -> bool {
    crate::account::email(s).is_some() || !crate::account::own_ai(s).is_empty()
}

/// Carries on with the task, on the model someone new would start with.
pub(super) fn resume(s: &mut App, tx: &mut Tx) {
    if let Some(model) = s.composer_ext.pickers.fallback_model() {
        s.apply_selection_for(crate::pickers::Kind::Model, &format!("{}:{}", model.provider, model.id));
    }
    carry_on(s, tx);
}

/// Asks for the rest of the task, on the model the chat already uses.
pub(super) fn carry_on(s: &mut App, tx: &mut Tx) {
    dispatch(s, Event::Dismiss);
    if s.composer.text.trim().is_empty() {
        s.composer.insert(t!("rune.trial.resume.ask"));
    }
    s.submit(false, tx);
}
