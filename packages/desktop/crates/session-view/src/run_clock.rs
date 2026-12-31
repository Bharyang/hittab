//! How long the open chat's job has been running, ticking each second at the end of the chat. It
//! counts from the prompt the job began with, over everything done since, and leaves out the time
//! the job rested in between (a paused goal).

use hittab_kit::model::{Message, message_created, run_start};
use rune::Tx;

use crate::TimelineHost;
use crate::line_reveal::wake::{WakeEvent, apply_wake};

/// The open chat's job, as last looked at.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct RunClock {
    pub session: String,
    /// Whole seconds the job has run.
    pub secs: i64,
    /// When this window saw it start, on the app clock.
    since: f64,
    /// How many messages `began` was worked out from.
    messages: usize,
    began: i64,
}

/// When the job in hand would have begun had it never rested in between.
fn began(messages: &[Message], now: i64) -> Option<i64> {
    let mut seen: Option<(i64, i64)> = None;
    let mut rested = false;
    for m in &messages[run_start(messages)..] {
        if let Message::Notice(n) = m {
            rested |= n.is_idle();
            continue;
        }
        let Some(at) = message_created(m) else { continue };
        let (start, ended) = seen.unwrap_or((at, at));
        let start = if rested { start + (at - ended).max(0) } else { start };
        let done = match m {
            Message::Assistant(a) => a.completed.get().unwrap_or(at),
            _ => at,
        };
        rested = false;
        seen = Some((start, ended.max(done)));
    }
    let (start, ended) = seen?;
    Some(if rested { start + (now - ended).max(0) } else { start })
}

mod ops {
    use hittab_kit::model::Transcript;

    use crate::TimelineHost;
    use crate::working::Working;

    pub(super) trait ClockOps: 'static {
        fn working_state(&self) -> &Working;
        fn working_state_mut(&mut self) -> &mut Working;
        fn now_ms_untracked(&self) -> i64;
        fn active_session_id(&self) -> Option<&str>;
        fn is_timeline_visible(&self) -> bool;
        fn session_revert(&self, session: &str) -> Option<&str>;
        fn visit_transcript(&self, session: &str, f: &mut dyn FnMut(&Transcript));
    }

    const _: Option<&dyn ClockOps> = None;

    impl<S: TimelineHost> ClockOps for S {
        fn working_state(&self) -> &Working { <S as TimelineHost>::working_state(self) }
        fn working_state_mut(&mut self) -> &mut Working { <S as TimelineHost>::working_state_mut(self) }
        fn now_ms_untracked(&self) -> i64 { <S as TimelineHost>::now_ms_untracked(self) }
        fn active_session_id(&self) -> Option<&str> { <S as TimelineHost>::active_session_id(self) }
        fn is_timeline_visible(&self) -> bool { <S as TimelineHost>::is_timeline_visible(self) }
        fn session_revert(&self, session: &str) -> Option<&str> { <S as TimelineHost>::session_revert(self, session) }
        fn visit_transcript(&self, session: &str, f: &mut dyn FnMut(&Transcript)) { let _ = <S as TimelineHost>::with_transcript(self, session, f); }
    }
}

/// Moves the open chat's clock on and wakes again at its next whole second. While the window is out
/// of sight it only moves on with whatever else happens. True when the time it shows changed.
#[inline]
pub(crate) fn poll<S: TimelineHost>(s: &mut S, tx: &mut Tx) -> bool {
    poll_ops(s, tx)
}

#[inline(never)]
fn poll_ops(s: &mut dyn ops::ClockOps, tx: &mut Tx) -> bool {
    let host: &dyn ops::ClockOps = s;
    let next = host.active_session_id().filter(|_| host.is_timeline_visible()).and_then(|id| {
        let since = host.working_state().since(id)?;
        let now = host.now_ms_untracked();
        let last = host.working_state().run_clock.as_ref().filter(|c| c.session == id && c.since == since);
        // The job has run for at least as long as this window has watched it, however little of
        // the chat is loaded.
        let watched = now - ((tx.clock() - since).max(0.0) * 1000.0) as i64;
        let mut read = None;
        host.visit_transcript(id, &mut |t| {
            let messages = &t.messages[..t.visible_len(host.session_revert(id))];
            let start = match last {
                Some(c) if c.messages == messages.len() => c.began,
                // Older messages let go to save memory never make the time jump back.
                _ => began(messages, now).unwrap_or(watched).min(last.map_or(watched, |c| c.began)),
            };
            read = Some((messages.len(), start.min(watched)));
        });
        let (messages, began) = read?;
        let ran = (now - began).max(0);
        let clock = RunClock { session: id.to_owned(), secs: ran / 1000, since, messages, began };
        Some((clock, (1000 - ran % 1000) as f64 / 1000.0))
    });
    let wait = next.as_ref().map(|(_, wait)| *wait).filter(|_| tx.window_visible());
    let event = wait.map_or(WakeEvent::Disarm, |wait| WakeEvent::Arm { now: tx.clock(), wait });
    let next = next.map(|(clock, _)| clock);
    apply_wake(&s.working_state().run_wake, event, tx);
    if s.working_state().run_clock == next {
        return false;
    }
    s.working_state_mut().run_clock = next;
    true
}
