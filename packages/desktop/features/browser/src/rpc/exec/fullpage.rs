//! Whole-page screenshots. The page is painted into the pane's own surface, so asking the engine for more than the
//! viewport repeats the visible part; instead the page scrolls one viewport at a time and the shots are joined.

use serde_json::{Value, json};

use super::super::super::host::BrowserRpcHost;
use super::capture::{decode_screenshot_pixels, encode_screenshot, screenshot_params};
use super::send_rpc_cdp;

const MAX_SHOTS: usize = 24;
const MAX_HEIGHT: f64 = 16_384.0;
const MAX_PIXELS: f64 = 16_000_000.0;

/// A page being captured one viewport at a time.
pub(in crate::rpc) struct Strips {
    pub cdp_req: u64,
    shooting: bool,
    view: (f64, f64),
    height: f64,
    home: (f64, f64),
    shots: Vec<(f64, String)>,
    at: f64,
}

/// What a finished answer leads to.
pub(super) enum Next {
    Waiting,
    Joined(Vec<(f64, String)>, f64, f64),
}

impl Strips {
    /// Starts at the top of the page, or none when all of it is already in view.
    pub(super) fn start(app: &mut dyn BrowserRpcHost, host_id: u64, metrics: &Value) -> Option<Result<Self, String>> {
        let number = |group: &str, key: &str| metrics.get(group)?.get(key)?.as_f64().filter(|v| v.is_finite());
        let view = (number("cssLayoutViewport", "clientWidth")?.max(1.0), number("cssLayoutViewport", "clientHeight")?.max(1.0));
        let full = number("cssContentSize", "height")?;
        if full <= view.1 + 1.0 {
            return None;
        }
        let home = (number("cssLayoutViewport", "pageX").unwrap_or(0.0), number("cssLayoutViewport", "pageY").unwrap_or(0.0));
        let height = full.min(MAX_HEIGHT).min(MAX_PIXELS / view.0).min(view.1 * MAX_SHOTS as f64);
        Some(scroll(app, host_id, SHOW, (0.0, 0.0)).map(|cdp_req| Self {
            cdp_req,
            shooting: false,
            view,
            height,
            home,
            shots: Vec::new(),
            at: 0.0,
        }))
    }

    /// Takes the answer to the last request and sends the next one.
    pub(super) fn step(&mut self, app: &mut dyn BrowserRpcHost, host_id: u64, answer: &Value, quality: Option<u64>) -> Result<Next, String> {
        if !self.shooting {
            self.at = answer.pointer("/result/value").and_then(Value::as_f64).unwrap_or(self.at);
            let params = screenshot_params("jpeg", quality.or(Some(90)), None);
            self.cdp_req = send_rpc_cdp(app, host_id, "Page.captureScreenshot", params, None)?;
            self.shooting = true;
            return Ok(Next::Waiting);
        }
        let Some(shot) = answer.get("data").and_then(Value::as_str) else {
            return Err("Screenshot response omitted image data.".to_owned());
        };
        let stuck = self.shots.last().is_some_and(|(last, _)| self.at <= *last);
        if !stuck {
            self.shots.push((self.at, shot.to_owned()));
        }
        if stuck || self.at + self.view.1 >= self.height - 1.0 || self.shots.len() >= MAX_SHOTS {
            self.restore(app, host_id);
            return Ok(Next::Joined(std::mem::take(&mut self.shots), self.view.1, self.height));
        }
        self.cdp_req = scroll(app, host_id, HIDE, (0.0, self.at + self.view.1))?;
        self.shooting = false;
        Ok(Next::Waiting)
    }

    /// Puts the page back as the person had it. Nothing waits for the answer.
    pub(super) fn restore(&self, app: &mut dyn BrowserRpcHost, host_id: u64) {
        let _ = scroll(app, host_id, SHOW, self.home);
    }
}

/// Headers and bars that stay put while the page scrolls would cover each join, so the ones already in a shot are
/// hidden for the rest.
const HIDE: &str = "const kept=window.__hittabShot??=[];for(const e of document.querySelectorAll('body *')){if(!/fixed|sticky/.test(getComputedStyle(e).position))continue;const b=e.getBoundingClientRect();if(b.bottom>0&&b.top<innerHeight&&!kept.some(k=>k[0]===e)){kept.push([e,e.style.getPropertyValue('visibility'),e.style.getPropertyPriority('visibility')]);e.style.setProperty('visibility','hidden','important')}}";
const SHOW: &str = "for(const [e,v,p] of window.__hittabShot??[])e.style.setProperty('visibility',v,p);delete window.__hittabShot;";

/// Scrolls and answers with the offset the page reached once it has painted. A page out of view paints no frames, so
/// a timer stands in for them.
fn scroll(app: &mut dyn BrowserRpcHost, host_id: u64, first: &str, (x, y): (f64, f64)) -> Result<u64, String> {
    let expression = format!(
        "(async()=>{{{first}window.scrollTo({{left:{x},top:{y},behavior:'instant'}});await Promise.race([new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))),new Promise(r=>setTimeout(r,300))]);await new Promise(r=>setTimeout(r,60));return window.scrollY}})()"
    );
    let params = json!({ "expression": expression, "awaitPromise": true, "returnByValue": true });
    app.browser_mut().host.send_cdp(host_id, "Runtime.evaluate", params, None)
}

/// Joins the shots into one picture, each adding only the rows below the one before.
pub(super) fn join(shots: &[(f64, String)], view: f64, height: f64, format: &str, quality: Option<u64>) -> Result<Vec<u8>, String> {
    use base64::Engine;
    let (mut width, mut channels, mut rows, mut out) = (0, 0, 0, Vec::new());
    for (at, shot) in shots {
        let (w, h, c, pixels) = base64::engine::general_purpose::STANDARD
            .decode(shot)
            .ok()
            .and_then(|bytes| decode_screenshot_pixels(&bytes, 32_768, 64_000_000))
            .ok_or("Screenshot image data was not readable.")?;
        if width == 0 {
            (width, channels) = (w, c);
        }
        if (w, c) != (width, channels) {
            break; // the pane changed size meanwhile
        }
        let scale = f64::from(h) / view;
        let top = (at * scale).round() as usize;
        let end = (top + h as usize).min((height * scale).round() as usize);
        if top > rows || end <= rows {
            break;
        }
        let row = w as usize * c;
        out.extend_from_slice(&pixels[(rows - top) * row..(end - top) * row]);
        rows = end;
    }
    encode_screenshot(format, quality, width, rows as u32, &out, channels).ok_or_else(|| "Could not encode the screenshot.".to_owned())
}
