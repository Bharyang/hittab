//! `record.start` / `record.stop`: a tab filmed as an animated GIF, for showing someone what was done.
//! A picture is taken a few times a second and drawn into the GIF on another thread, so no more than
//! one is ever in memory. Nothing leaves the app before `record.stop`, which is allowed only when every
//! page the tab showed meanwhile is.

use std::sync::mpsc::{self, Receiver};
use std::time::Duration;

use base64::Engine;
use hittab_kit::browser_rpc::{Command, MAX_FILE_BYTES, Outcome, TargetMeta, failure_code, new_file_id};
use rune::time::Instant;
use serde_json::{Value, json};

use super::super::super::host::BrowserRpcHost;
use super::super::session::{CapturedFile, SessionAttachment, push_recording_url};
use super::capture::{decode_screenshot_pixels, resize_triangle};
use super::gif::Film;
use super::profile::{NAVIGATED_DURING_STOP_MSG, recording_capture_outcome, recording_started_outcome, resolve_profile_tab};
use super::profile_analyze::{RESOURCES_OVERFLOW_MSG, authorized_matches};
use super::{ExecPhase, StepOutcome, op_fail, send_rpc_cdp};

const DEFAULT_MS: u64 = 30_000;
const LONGEST_MS: u64 = 60_000;
const DEFAULT_WIDTH: u64 = 960;
/// A picture that takes longer than this is given up, and the next one is taken.
const PATIENCE: Duration = Duration::from_secs(5);
/// A film this long is finished early. One more picture always fits below `MAX_FILE_BYTES`, or is left out.
const FULL: usize = MAX_FILE_BYTES - 512 * 1024;

pub(in super::super) struct Recording {
    pub host_id: u64,
    pub key: String,
    pub resources: Vec<String>,
    pub resources_overflow: bool,
    began: Instant,
    ends: Instant,
    width: u32,
    stage: Stage,
}

enum Stage {
    /// Until the next picture is due.
    Resting { until: Instant, film: Box<Film> },
    /// The page is asked for a picture.
    Asking { cdp_req: u64, asked: Instant, film: Box<Film> },
    /// It is being drawn into the film.
    Drawing { asked: Instant, drawn: Receiver<Box<Film>> },
    /// The file waits for `record.stop`: its id, how long it is, and whether it was cut short.
    Finished(Result<(String, f64, bool), String>),
}

pub(super) struct RecordState {
    pub host_id: u64,
    authorized: Option<TargetMeta>,
}

impl Recording {
    /// The tab that is being filmed right now.
    pub fn live_tab(&self) -> Option<u64> {
        (!matches!(self.stage, Stage::Finished(_))).then_some(self.host_id)
    }

    /// Gives the recording up.
    pub fn abort(self, app: &mut dyn BrowserRpcHost) {
        if let Stage::Asking { cdp_req, .. } = self.stage {
            app.browser_mut().host.cancel_cdp(cdp_req);
        }
    }

    /// Rests until the next picture, or finishes when the time or the space is used up.
    fn onward(&mut self, att: &mut SessionAttachment, app: &dyn BrowserRpcHost, film: Box<Film>, asked: Instant, now: Instant) -> Stage {
        let full = film.len() >= FULL;
        if now < self.ends && !full {
            // The fuller the film, the fewer pictures: a page that never sits still lasts longer.
            let gap = match film.len() {
                0..2_000_000 => 250,
                2_000_000..3_500_000 => 500,
                _ => 1_000,
            };
            let until = (asked + Duration::from_millis(gap)).max(now + Duration::from_millis(50)).min(self.ends);
            return Stage::Resting { until, film };
        }
        Stage::Finished(self.finish(att, app, *film, full, now))
    }

    fn finish(&mut self, att: &mut SessionAttachment, app: &dyn BrowserRpcHost, film: Film, cut: bool, now: Instant) -> Result<(String, f64, bool), String> {
        for url in att.source_urls(app, self.host_id)? {
            push_recording_url(&mut self.resources, &mut self.resources_overflow, &url);
        }
        if self.resources_overflow {
            return Err(RESOURCES_OVERFLOW_MSG.to_owned());
        }
        let long = now.saturating_duration_since(self.began);
        let bytes = film
            .finish(long.as_millis() as u64)
            .ok_or("The page gave no picture while it was recorded. Check that the tab shows a page, then record again.")?;
        if bytes.len() > MAX_FILE_BYTES {
            return Err("The recording is larger than the 5 MiB transfer limit. Record again with a smaller maxWidth.".to_owned());
        }
        let id = new_file_id();
        att.record_capture(self.host_id, CapturedFile {
            id: id.clone(),
            name: "recording.gif".into(),
            mime: "image/gif".into(),
            bytes,
            resources: self.resources.clone(),
        });
        Ok((id, long.as_secs_f64() * 1000.0, cut))
    }

    /// Takes the recording as far as it goes now. Returns when to look again.
    fn step(&mut self, att: &mut SessionAttachment, app: &mut dyn BrowserRpcHost, now: Instant) -> Option<Instant> {
        loop {
            let lost = Stage::Finished(Err("The recording stopped unexpectedly. Record again.".to_owned()));
            let (stage, wait) = match std::mem::replace(&mut self.stage, lost) {
                Stage::Finished(saved) => (Stage::Finished(saved), Some(None)),
                Stage::Resting { until, film } if now < until => (Stage::Resting { until, film }, Some(Some(until))),
                Stage::Resting { film, .. } => {
                    match send_rpc_cdp(app, self.host_id, "Page.captureScreenshot", json!({ "format": "png" }), None) {
                        Ok(cdp_req) => (Stage::Asking { cdp_req, asked: now, film }, None),
                        Err(_) => (self.onward(att, app, film, now, now), None),
                    }
                }
                Stage::Asking { cdp_req, asked, film } => match app.browser_mut().host.take_cdp_response(cdp_req) {
                    None if now < asked + PATIENCE => (Stage::Asking { cdp_req, asked, film }, Some(Some(asked + PATIENCE))),
                    None => {
                        app.browser_mut().host.cancel_cdp(cdp_req);
                        (self.onward(att, app, film, asked, now), None)
                    }
                    Some(answer) => (self.shown(att, app, answer.ok(), asked, film, now), None),
                },
                Stage::Drawing { asked, drawn } => match drawn.try_recv() {
                    Ok(film) => (self.onward(att, app, film, asked, now), None),
                    // The thread wakes the app when it is done.
                    Err(mpsc::TryRecvError::Empty) => (Stage::Drawing { asked, drawn }, Some(Some(now + PATIENCE))),
                    Err(mpsc::TryRecvError::Disconnected) => {
                        (Stage::Finished(Err("The recording could not be drawn. Record again.".to_owned())), None)
                    }
                },
            };
            self.stage = stage;
            if let Some(until) = wait {
                return until;
            }
            // Whoever waits for the file is told in the next round.
            if matches!(self.stage, Stage::Finished(_)) {
                return Some(now);
            }
        }
    }

    /// The page answered. Its picture counts only when the addresses it may show are known.
    fn shown(&mut self, att: &mut SessionAttachment, app: &dyn BrowserRpcHost, answer: Option<Value>, asked: Instant, film: Box<Film>, now: Instant) -> Stage {
        let picture = answer.and_then(|mut answer| match answer.get_mut("data").map(Value::take) {
            Some(Value::String(data)) => Some(data),
            _ => None,
        });
        let (Some(picture), Ok(urls)) = (picture, att.source_urls(app, self.host_id)) else {
            return self.onward(att, app, film, asked, now);
        };
        for url in urls {
            push_recording_url(&mut self.resources, &mut self.resources_overflow, &url);
        }
        let (tx, drawn) = mpsc::channel();
        let (width, at, waker) = (self.width, asked.saturating_duration_since(self.began).as_millis() as u64, att.waker.clone());
        // A thread that can't start drops `tx`, which ends the recording.
        let _ = std::thread::Builder::new().name("browser-rpc-film".into()).spawn(move || {
            let _ = tx.send(draw(film, &picture, width, at));
            if let Some(wake) = waker {
                wake();
            }
        });
        Stage::Drawing { asked, drawn }
    }
}

/// Adds one picture to the film. One that can't be read is left out.
fn draw(mut film: Box<Film>, picture: &str, width: u32, at: u64) -> Box<Film> {
    let Some((w, h, channels, pixels)) = base64::engine::general_purpose::STANDARD
        .decode(picture.trim())
        .ok()
        .and_then(|bytes| decode_screenshot_pixels(&bytes, 32_768, 64_000_000))
    else {
        return film;
    };
    let rgb: Vec<u8> = if channels == 4 { pixels.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect() } else { pixels };
    if w <= width {
        film.add(w, h, rgb, at);
        return film;
    }
    let height = (u64::from(h) * u64::from(width) / u64::from(w)).max(1) as u32;
    film.add(width, height, resize_triangle::<3>(&rgb, w, h, width, height), at);
    film
}

pub(in super::super) fn poll(att: &mut SessionAttachment, app: &mut dyn BrowserRpcHost, now: Instant) -> Option<Instant> {
    let mut rec = att.recording.take()?;
    let wake = rec.step(att, app, now);
    att.recording = Some(rec);
    wake
}

pub(super) fn try_start(att: &mut SessionAttachment, app: &mut dyn BrowserRpcHost, cmd: &Command, now: Instant) -> Option<StepOutcome> {
    match cmd.action_type()? {
        "record.start" => Some(StepOutcome::from_res(start(att, app, cmd, now))),
        "record.stop" => Some(StepOutcome::from_res(stop(att, app, cmd, now))),
        _ => None,
    }
}

fn start(att: &mut SessionAttachment, app: &mut dyn BrowserRpcHost, cmd: &Command, now: Instant) -> Result<StepOutcome, Outcome> {
    let host_id = resolve_profile_tab(att, app, cmd, "record.start", false)?;
    if att.recording.as_ref().is_some_and(|r| r.live_tab().is_some()) {
        return Err(op_fail("A tab is already being recorded. Finish it with browser.record.stop({tabID}) first."));
    }
    let number = |name: &str, default: u64| cmd.action.get(name).and_then(Value::as_u64).unwrap_or(default);
    let long = number("durationMs", DEFAULT_MS).clamp(1_000, LONGEST_MS);
    let resources = att.source_urls(app, host_id).map_err(op_fail)?;
    app.browser_mut().host.set_agent_driven(host_id, true);
    att.recording = Some(Recording {
        host_id,
        key: format!("record:{host_id}:{}", new_file_id()),
        resources,
        resources_overflow: false,
        began: now,
        ends: now + Duration::from_millis(long),
        width: number("maxWidth", DEFAULT_WIDTH).clamp(320, 1_280) as u32,
        stage: Stage::Resting { until: now, film: Box::new(Film::new()) },
    });
    let out = recording_started_outcome(att, app, host_id).unwrap_or_else(|| op_fail("Tab unavailable."));
    Ok(StepOutcome::Done(out))
}

fn stop(att: &mut SessionAttachment, app: &mut dyn BrowserRpcHost, cmd: &Command, now: Instant) -> Result<StepOutcome, Outcome> {
    let host_id = resolve_profile_tab(att, app, cmd, "record.stop", false)?;
    let Some(rec) = att.recording.as_mut().filter(|r| r.host_id == host_id) else {
        return Err(op_fail("This tab is not being recorded. Start with browser.record.start({tabID})."));
    };
    // One last picture shows how it ended.
    rec.ends = rec.ends.min(now);
    if let Stage::Resting { until, .. } = &mut rec.stage {
        *until = now;
    }
    Ok(StepOutcome::Pending(ExecPhase::Record(RecordState { host_id, authorized: cmd.target.clone() })))
}

/// Waits for the last picture, then hands the file over.
pub(super) fn step_stop(att: &mut SessionAttachment, app: &dyn BrowserRpcHost, st: &RecordState) -> Option<Outcome> {
    let Some(rec) = att.recording.take_if(|r| r.host_id == st.host_id && r.live_tab().is_none()) else {
        let live = att.recording.as_ref().is_some_and(|r| r.host_id == st.host_id);
        return (!live).then(|| op_fail("The recording was lost because the browser restarted or the tab closed. Record again."));
    };
    if rec.resources_overflow {
        return Some(op_fail(RESOURCES_OVERFLOW_MSG));
    }
    if !authorized_matches(st.authorized.as_ref(), &rec.key, &rec.resources) {
        att.recording = Some(rec);
        return Some(Outcome::fail(failure_code::DOCUMENT_CHANGED, NAVIGATED_DURING_STOP_MSG));
    }
    let Stage::Finished(saved) = rec.stage else { return None };
    Some(match saved {
        Ok((file, long, cut)) => recording_capture_outcome(att, app, st.host_id, &file, long, Some(cut), true)
            .unwrap_or_else(|| op_fail("Tab unavailable.")),
        Err(why) => op_fail(why),
    })
}
