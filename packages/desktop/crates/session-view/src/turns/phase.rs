//! Where a turn stands, which decides how its last thoughts and words show.

use hittab_kit::model::Message;

use super::Entry;

#[derive(Clone, Copy, PartialEq, Eq)]
pub(crate) enum Phase {
    Live,
    /// Live with a step list, over a status line that says when the agent thinks.
    Listed,
    Interrupted,
    Settled,
}

impl Phase {
    pub(crate) fn of(entries: &[Entry], live: bool, stopped: bool) -> Self {
        if stopped || aborted(entries) { Self::Interrupted } else if live { Self::Live } else { Self::Settled }
    }

    /// This phase of a turn that ends `messages`.
    pub(crate) fn listed(self, messages: &[Message]) -> Self {
        if self == Self::Live && crate::timeline::steps::listed(messages) { Self::Listed } else { self }
    }

    pub(crate) fn live(self) -> bool {
        matches!(self, Self::Live | Self::Listed)
    }
}

pub(super) fn aborted(entries: &[Entry]) -> bool {
    entries.iter().rev().find_map(|e| match e {
        Entry::Step(a) => Some(a.failure().is_some_and(|f| crate::timeline::interrupted(&f.kind))),
        _ => None,
    }).unwrap_or(false)
}
