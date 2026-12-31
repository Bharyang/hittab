//! Settings > Telegram: a code to scan that lets the person use HitTab on this computer from
//! their phone (`/api/experimental/telegram`). The page follows the connection while it is open.

use std::time::Duration;

use hittab_i18n::t;
use hittab_kit::client::Server;
use hittab_kit::servers::ServerKey;
use hittab_ui::palette::{Pal, kit};
use hittab_ui::widgets::button;
use rune::machine::Effects;
use rune::{Color, El, Tx, col, el, icon, row, text};
use rune_kit::ButtonVariant;
use rune_theme_opencode::icons as ic;
use serde_json::Value;

use super::{BODY, NAME, Page, catalog, header, page, section};
use crate::host::SettingsHost;
use crate::jobs::{SettingsJob, SettingsRequest};

const PATH: &str = "/api/experimental/telegram";
/// The server holds a read for 20 seconds, until the connection changes.
const WATCH_WITHIN: Duration = Duration::from_secs(40);
const CODE: f32 = 216.0;

/// `Telegram.Info` of the server's API.
#[derive(Clone, Debug)]
pub enum Info {
    Off,
    Waiting { url: String },
    Linked { person: String, computer: String, problem: Option<String> },
}

impl Info {
    fn read(v: &Value) -> Option<Self> {
        let words = |key: &str| v[key].as_str().map(str::to_owned);
        match v["status"].as_str()? {
            "off" => Some(Info::Off),
            "waiting" => Some(Info::Waiting { url: words("url")? }),
            "linked" => Some(Info::Linked { person: words("person")?, computer: words("computer")?, problem: words("problem") }),
            _ => None,
        }
    }
}

/// Why nobody is connected, when there is something to say about it.
#[derive(Clone, Debug)]
enum Why {
    Fresh,
    /// The code ran out before anyone used it.
    Expired,
    Failed(String),
}

#[derive(Debug, Default)]
enum Stage {
    #[default]
    Unread,
    /// `connect`: they asked for a code before it was known whether they need one.
    Reading { connect: bool },
    Off(Why),
    Linking,
    Waiting { url: String },
    Linked { person: String, computer: String, problem: Option<String> },
    Leaving,
}

/// Whether a read that waits for a change is on its way. One is enough.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
enum Watch {
    #[default]
    Idle,
    Running,
}

#[derive(Default)]
pub struct State {
    stage: Stage,
    watch: Watch,
}

#[derive(Debug)]
enum Event {
    Open,
    Connect,
    Disconnect,
    Read(Result<Info, String>),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Work {
    Load,
    Watch,
    Link,
    Unlink,
}

#[derive(Clone, Debug)]
pub struct Done {
    work: Work,
    result: Result<Info, String>,
}

impl Stage {
    fn step(&mut self, event: Event) -> Effects<Work> {
        match (std::mem::take(self), event) {
            (Stage::Unread | Stage::Off(_) | Stage::Waiting { .. } | Stage::Linked { .. }, Event::Open) => {
                *self = Stage::Reading { connect: false };
                return Effects::one(Work::Load);
            }
            (Stage::Reading { .. }, Event::Connect) => *self = Stage::Reading { connect: true },
            (Stage::Off(_), Event::Connect) | (Stage::Reading { connect: true }, Event::Read(Ok(Info::Off))) => {
                *self = Stage::Linking;
                return Effects::one(Work::Link);
            }
            (Stage::Linked { .. }, Event::Disconnect) => {
                *self = Stage::Leaving;
                return Effects::one(Work::Unlink);
            }
            // The read that was waiting before they pressed says what was.
            (Stage::Linking, Event::Read(Ok(Info::Off))) => *self = Stage::Linking,
            (Stage::Leaving, Event::Read(Ok(Info::Linked { .. }))) => *self = Stage::Leaving,
            (Stage::Waiting { .. }, Event::Read(Ok(Info::Off))) => *self = Stage::Off(Why::Expired),
            (_, Event::Read(Ok(Info::Off))) => *self = Stage::Off(Why::Fresh),
            (_, Event::Read(Ok(Info::Waiting { url }))) => {
                *self = Stage::Waiting { url };
                return Effects::one(Work::Watch);
            }
            (_, Event::Read(Ok(Info::Linked { person, computer, problem }))) => {
                *self = Stage::Linked { person, computer, problem };
                return Effects::one(Work::Watch);
            }
            (_, Event::Read(Err(why))) => *self = Stage::Off(Why::Failed(why)),
            (state, _) => *self = state,
        }
        Effects::none()
    }
}

fn dispatch(host: &mut dyn SettingsHost, event: Event) {
    let works = host.settings_pages_mut().telegram.stage.step(event);
    for work in works {
        if work == Work::Watch {
            let watch = &mut host.settings_pages_mut().telegram.watch;
            if *watch == Watch::Running {
                continue;
            }
            *watch = Watch::Running;
        }
        let key = host.settings_pages().server.key.clone();
        host.spawn_job(SettingsJob::ForServer { server: key.clone(), request: SettingsRequest::Telegram { key, work } });
    }
}

pub fn load(host: &mut dyn SettingsHost) {
    dispatch(host, Event::Open);
}

/// Shows a code right away, for someone who came here to connect.
pub fn connect(host: &mut dyn SettingsHost, tx: &mut Tx) {
    tx.instant();
    if !host.can_write() {
        host.toast_fail(t!("common.requestFailed").into(), t!("rune.jobs.readOnly").into());
        return;
    }
    dispatch(host, Event::Connect);
}

pub(crate) fn apply(host: &mut dyn SettingsHost, key: ServerKey, done: Done, tx: &mut Tx) {
    if done.work == Work::Watch {
        host.settings_pages_mut().telegram.watch = Watch::Idle;
    }
    let pages = host.settings_pages();
    // Nobody is looking any more. The page reads again when it opens.
    if !host.settings_open() || pages.page != Page::Telegram {
        host.settings_pages_mut().telegram.stage = Stage::Unread;
        return;
    }
    // Settings moved to another server meanwhile, whose own answer is on its way.
    if key != pages.server.key {
        return;
    }
    tx.instant();
    dispatch(host, Event::Read(done.result));
}

/// Runs one piece of work against the server, off the UI's thread.
pub(crate) async fn run(srv: &Server, work: Work) -> Done {
    let answer = match work {
        Work::Load => srv.call("GET", PATH, None).await,
        Work::Watch => srv.call_within("GET", &format!("{PATH}/changed"), None, WATCH_WITHIN).await,
        Work::Link => srv.call("POST", &format!("{PATH}/link"), None).await,
        Work::Unlink => srv.call("DELETE", PATH, None).await,
    };
    let result = answer.and_then(|x| Info::read(&x["data"]).ok_or_else(|| t!("rune.settings.behavior.unsupported").to_owned()));
    Done { work, result }
}

/// Shows a connection, for the app's sample screens.
pub fn seed(host: &mut dyn SettingsHost, info: Info) {
    host.settings_pages_mut().telegram.stage = match info {
        Info::Off => Stage::Off(Why::Fresh),
        Info::Waiting { url } => Stage::Waiting { url },
        Info::Linked { person, computer, problem } => Stage::Linked { person, computer, problem },
    };
}

fn line(p: &Pal, words: impl Into<String>) -> El {
    text(words.into()).font(BODY).color(p.muted).wrap().w_full()
}

fn step(p: &Pal, number: &str, words: &str) -> El {
    row().w_full().gap(10.0)
        .child(el().size(20.0, 20.0).radius(10.0).center().fill(p.layer3).child(text(number.to_owned()).font(NAME).color(p.text)))
        .child(col().grow(1.0).shrink().min_w(0.0).child(text(words.to_owned()).font(BODY).color(p.text).wrap().w_full()))
}

fn offer<H: SettingsHost + 'static>(p: &Pal, why: Option<&Why>) -> El {
    let note = match why {
        Some(Why::Expired) => Some(line(p, t!("rune.telegram.expired")).key("telegram-expired")),
        Some(Why::Failed(why)) => Some(text(why.clone()).key("telegram-failed").role("alert").font(BODY).color(p.danger).wrap().w_full()),
        Some(Why::Fresh) | None => None,
    };
    let label = match why {
        None => t!("rune.telegram.preparing"),
        Some(Why::Expired) => t!("rune.telegram.again"),
        Some(Why::Fresh | Why::Failed(_)) => t!("rune.telegram.connect"),
    };
    let press = button(label, ButtonVariant::Contrast)
        .disabled(why.is_none())
        .on_press(|s: &mut H, tx: &mut Tx| connect(s, tx))
        .build(&kit(p))
        .key("telegram-connect");
    col().key("telegram-offer").w_full().py(20.0).gap(14.0)
        .child(line(p, t!("rune.telegram.about")))
        .children(note)
        .child(row().child(press))
}

fn code<H: SettingsHost + 'static>(s: &H, p: &Pal, url: &str) -> El {
    // A camera needs dark on white, whatever the theme.
    let picture = el().key("telegram-code").role("img").label(t!("rune.telegram.code")).size(CODE, CODE).radius(12.0).center().fill(Color::WHITE)
        .child(s.qr_code(url, CODE - 8.0));
    let link = url.to_owned();
    let here = button(t!("rune.telegram.here"), ButtonVariant::Neutral)
        .on_press(move |s: &mut H, tx: &mut Tx| s.open_external(&link, tx))
        .build(&kit(p))
        .key("telegram-here");
    let steps = col().grow(1.0).shrink().min_w(200.0).gap(14.0)
        .child(step(p, "1", t!("rune.telegram.step.scan")))
        .child(step(p, "2", t!("rune.telegram.step.start")))
        .child(line(p, t!("rune.telegram.waiting")))
        .child(row().child(here));
    row().key("telegram-waiting").w_full().py(20.0).gap(24.0).center_y().child(picture).child(steps)
}

/// Settings shows the computer the app runs on, the only one this app can keep awake.
fn here(s: &dyn SettingsHost) -> bool {
    !cfg!(target_arch = "wasm32") && s.settings_pages().server.key.is_sidecar()
}

/// Telegram gets no answer from a computer that fell asleep. The row stays in sight while it's on,
/// so it can always be turned off.
fn awake<H: SettingsHost + 'static>(s: &H, p: &Pal) -> Option<El> {
    let on = s.settings().keep_awake;
    let linked = matches!(s.settings_pages().telegram.stage, Stage::Linked { .. });
    (here(s) && (on || linked)).then(|| {
        let control = crate::switch(p, "telegram-awake-switch", on)
            .on_press(|s: &mut H| crate::change_settings(s, |x| x.keep_awake = !x.keep_awake));
        crate::setting(p, "telegram-awake", t!("rune.telegram.awake.title"), t!("rune.telegram.awake.description"), control)
    })
}

fn linked<H: SettingsHost + 'static>(p: &Pal, person: &str, computer: &str, problem: Option<&str>) -> Vec<El> {
    let leave = button(t!("rune.telegram.disconnect"), ButtonVariant::GhostMuted)
        .on_press(|s: &mut H, tx: &mut Tx| {
            tx.instant();
            // Nobody asks for anything from a phone any more, so it may sleep again.
            if here(s) && s.settings().keep_awake {
                crate::change_settings(s, |x| x.keep_awake = false);
            }
            dispatch(s, Event::Disconnect);
        })
        .build(&kit(p))
        .key("telegram-disconnect");
    let title = if person.is_empty() { t!("rune.telegram.linked").to_owned() } else { t!("rune.telegram.linkedTo", person = person) };
    let status = row().key("telegram-linked").w_full().py(14.0).gap(12.0).center_y()
        .child(icon(&ic::CIRCLE_CHECK, 16.0).color(p.icon_muted))
        .child(col().grow(1.0).shrink().min_w(0.0).gap(2.0)
            .child(text(title).font(NAME).color(p.text).truncate())
            .child(text(t!("rune.telegram.computer", computer = computer)).font(BODY).color(p.muted).truncate()))
        .child(leave);
    let problem = problem.map(|why| text(why.to_owned()).key("telegram-problem").role("alert").font(BODY).color(p.danger).wrap().w_full().py(12.0));
    std::iter::once(status).chain(problem).collect()
}

fn uses(p: &Pal) -> El {
    let rows = [
        t!("rune.telegram.use.write"),
        t!("rune.telegram.use.approve"),
        t!("rune.telegram.use.goal"),
        t!("rune.telegram.use.pause"),
        t!("rune.telegram.use.chats"),
    ];
    let rows = rows.map(|words| text(words).font(BODY).color(p.text).wrap().w_full().py(10.0));
    section(p, "telegram-uses", Some(t!("rune.telegram.use.title")), catalog(p, "telegram-uses-list", rows.into()))
}

pub fn view<H: SettingsHost + 'static>(s: &H, p: &Pal) -> El {
    let mut first = match &s.settings_pages().telegram.stage {
        Stage::Unread | Stage::Reading { .. } | Stage::Linking | Stage::Leaving => vec![offer::<H>(p, None)],
        Stage::Off(why) => vec![offer::<H>(p, Some(why))],
        Stage::Waiting { url } => vec![code(s, p, url)],
        Stage::Linked { person, computer, problem } => linked::<H>(p, person, computer, problem.as_deref()),
    };
    first.extend(awake(s, p));
    let body = col().w_full().gap(32.0)
        .child(catalog(p, "telegram-card", first))
        .child(uses(p))
        .child(line(p, t!("rune.telegram.note")));
    page(p, "settings-telegram-page", header(p, t!("rune.telegram.title"), t!("rune.telegram.description")), body)
}
