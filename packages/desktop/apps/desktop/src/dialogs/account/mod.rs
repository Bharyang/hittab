//! The HitTab account, all inside the app: signing in or creating an account with an email and
//! password, using the website's one-time sign-in link, the plan, the saved card and the plans on
//! sale, and founding membership (Settings › Founding members, [`founders`]).
//!
//! Card numbers are only ever typed on the card company's own page, which opens in the browser.

pub(crate) mod founders;
mod view;

use hittab_i18n::t;
use hittab_kernel::Slot;
use hittab_kit::integration::AttemptStatus;
use hittab_kit::servers::ServerKey;
use rune::{SecretInput, TextEdit, Tx};
use serde::Deserialize;
use serde_json::{Value, json};
use std::time::Duration;

use crate::App;
use crate::go_limit::buy::{self, Buy};
use crate::jobs::Apply;

pub(crate) use view::view;

pub(crate) const OVERLAY_ID: &str = "dialog.account";
/// The integration a HitTab sign-in belongs to, and its sign-in method.
pub(crate) const HITTAB: &str = "hittab";
const METHOD: &str = "device";
/// How long the website's offer is taken as current, in seconds.
const WELCOME_AGE: f64 = 600.0;

pub(crate) static ACCOUNT: Slot<Account> = Slot::new();

#[derive(Default)]
pub(crate) struct Account {
    pub state: State,
    /// The plan, the card and what can be bought, while the account shows.
    pub buy: Buy,
    pub email: TextEdit,
    pub password: SecretInput,
    pub founder: founders::Founder,
    welcome: Welcome,
    /// The last thing asked of the server; an answer to anything older is ignored.
    attempt: u64,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) enum State {
    #[default]
    Closed,
    Form { create: bool, status: Status },
    /// The website's one-time code, held until a server is connected.
    LinkWaiting { code: String },
    LinkChecking { code: String },
    /// Whose account the code opens. The person says yes first: a link from elsewhere could
    /// otherwise put their work in someone else's account.
    LinkAsking { code: String, email: String, status: Status },
    LinkFailed(String),
    /// Signed in: [`Account::buy`] has the rest.
    Open,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) enum Status {
    #[default]
    Idle,
    Sending,
    Failed(String),
}

pub(crate) enum Event {
    Show { signed_in: bool, create: bool },
    Switch { create: bool },
    Submit,
    Link(String),
    Ready,
    LinkRead(Result<String, String>),
    Entered(Result<(), String>),
    Close,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Effect {
    SignIn { create: bool },
    ReadLink(String),
    UseLink(String),
    /// Reads the plan, the card and the plans on sale.
    Load,
}

pub(crate) fn step(state: &mut State, event: Event) -> Option<Effect> {
    match (std::mem::take(state), event) {
        (_, Event::Close) => None,
        (_, Event::Show { signed_in: true, .. }) => {
            *state = State::Open;
            Some(Effect::Load)
        }
        (_, Event::Show { create, .. }) => {
            *state = State::Form { create, status: Status::Idle };
            None
        }
        (_, Event::Link(code)) => {
            *state = State::LinkWaiting { code };
            None
        }
        (State::Form { status: Status::Idle | Status::Failed(_), .. }, Event::Switch { create }) => {
            *state = State::Form { create, status: Status::Idle };
            None
        }
        (State::Form { create, status: Status::Idle | Status::Failed(_) }, Event::Submit) => {
            *state = State::Form { create, status: Status::Sending };
            Some(Effect::SignIn { create })
        }
        (State::LinkWaiting { code }, Event::Ready) => {
            *state = State::LinkChecking { code: code.clone() };
            Some(Effect::ReadLink(code))
        }
        (State::LinkChecking { code }, Event::LinkRead(read)) => {
            *state = match read {
                Ok(email) => State::LinkAsking { code, email, status: Status::Idle },
                Err(why) => State::LinkFailed(why),
            };
            None
        }
        (State::LinkAsking { code, email, status: Status::Idle | Status::Failed(_) }, Event::Submit) => {
            *state = State::LinkAsking { code: code.clone(), email, status: Status::Sending };
            Some(Effect::UseLink(code))
        }
        (State::Form { status: Status::Sending, .. } | State::LinkAsking { status: Status::Sending, .. }, Event::Entered(Ok(()))) => {
            *state = State::Open;
            Some(Effect::Load)
        }
        (State::Form { create, status: Status::Sending }, Event::Entered(Err(why))) => {
            *state = State::Form { create, status: Status::Failed(why) };
            None
        }
        (State::LinkAsking { code, email, status: Status::Sending }, Event::Entered(Err(why))) => {
            *state = State::LinkAsking { code, email, status: Status::Failed(why) };
            None
        }
        (was, _) => {
            *state = was;
            None
        }
    }
}

/// What HitTab gives new accounts, and how founding membership stands.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct Offer {
    pub credit: i64,
    pub signups: bool,
    pub founders: Option<Places>,
}

/// Founding membership's places and amounts, in cents.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
pub(crate) struct Places {
    pub open: bool,
    pub places: i64,
    pub left: i64,
    pub minimum: i64,
    pub maximum: i64,
    pub logo: i64,
}

#[derive(Default)]
enum Welcome {
    #[default]
    Unread,
    Reading(ServerKey),
    /// `None` when HitTab couldn't be reached.
    Read { server: ServerKey, at: f64, offer: Option<Offer> },
}

/// What HitTab offers now, once read.
pub(crate) fn offer(s: &App) -> Option<&Offer> {
    match &s.kernel.slots.get(&ACCOUNT).welcome {
        Welcome::Read { offer, .. } => offer.as_ref(),
        _ => None,
    }
}

/// Whether signing up gives free credit now, so nothing is promised that isn't given.
pub(crate) fn gives_credit(s: &App) -> bool {
    offer(s).is_some_and(|o| o.signups && o.credit > 0)
}

/// The open project's list: with a project open, that one is kept up to date and the default one may not be.
fn integrations(s: &App) -> Option<&[std::sync::Arc<hittab_kit::integration::Integration>]> {
    let dir = crate::connect::ConnectHost::agent_directory_ref(s);
    s.integrations(dir.as_deref().filter(|d| !d.is_empty()))
}

/// Signed out for certain, not merely still reading.
pub(crate) fn signed_out(s: &App) -> bool {
    integrations(s).is_some() && email(s).is_none()
}

/// The signed-in account's name. One whose sign-in has ended is signed out, so the form is offered again.
pub(crate) fn email(s: &App) -> Option<String> {
    integrations(s)?.iter().find(|i| i.id == HITTAB)?.accounts().iter().find(|c| c.status.is_none()).map(|c| c.label.clone())
}

pub(crate) fn is_open(s: &App) -> bool {
    s.kernel.slots.get(&ACCOUNT).state != State::Closed
}

/// Opens the account, or the way into one: a new account where new ones get free credit.
pub(crate) fn open(s: &mut App, tx: &mut Tx) {
    let signed_in = email(s).is_some();
    let create = gives_credit(s);
    dispatch(s, Event::Show { signed_in, create }, tx);
    if !signed_in {
        tx.focus("account-email", false);
    }
}

/// Opens the form even with an account already here, to add another or sign in again.
pub(crate) fn sign_in(s: &mut App, tx: &mut Tx) {
    let create = gives_credit(s) && email(s).is_none();
    dispatch(s, Event::Show { signed_in: false, create }, tx);
    tx.focus("account-email", false);
}

pub(crate) fn close(s: &mut App, tx: &mut Tx) {
    dispatch(s, Event::Close, tx);
    hittab_kernel::AppOverlays::on_overlay_closed(s, OVERLAY_ID);
}

/// The website's "Open HitTab" link arrived with its one-time code.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn open_link(s: &mut App, code: String, tx: &mut Tx) {
    dispatch(s, Event::Link(code), tx);
}

pub(crate) fn dispatch(s: &mut App, event: Event, tx: &mut Tx) {
    tx.instant();
    let account = s.kernel.slots.get_mut(&ACCOUNT);
    let effect = step(&mut account.state, event);
    if !matches!(account.state, State::Form { .. }) {
        account.password.clear_and_hide();
    }
    match effect {
        None => {}
        Some(Effect::SignIn { create }) => {
            let email = account.email.text.trim().to_owned();
            let password = account.password.expose_secret(str::to_owned);
            enter(s, json!({ "email": email, "password": password, "create": create }));
        }
        Some(Effect::UseLink(code)) => enter(s, json!({ "link": code })),
        Some(Effect::ReadLink(code)) => read_link(s, code),
        Some(Effect::Load) => load(s, tx),
    }
}

fn load(s: &mut App, tx: &mut Tx) {
    s.kernel.slots.get_mut(&ACCOUNT).buy = Buy::None;
    pay(s, buy::Event::Load, tx);
}

/// A step of adding a card or buying a plan.
pub(crate) fn pay(s: &mut App, event: buy::Event, tx: &mut Tx) {
    tx.instant();
    match buy::step(&mut s.kernel.slots.get_mut(&ACCOUNT).buy, event) {
        None => {}
        Some(buy::Effect::Read) => buy::read(s, pay),
        Some(buy::Effect::Send(order)) => buy::charge(s, order, pay),
        Some(buy::Effect::AddCard) => buy::card_page(s, pay),
        Some(buy::Effect::Paid) => {
            crate::status_toast::succeed(s, t!("rune.buy.paid.title"), t!("rune.buy.paid.description"));
            refresh_usage(s);
            load(s, tx);
        }
    }
}

fn refresh_usage(s: &mut App) {
    let server = s.checkout.active_untracked().clone();
    hittab_feature_settings::pages::go_usage::invalidate(s, &server);
}

fn next_attempt(s: &mut App) -> u64 {
    let account = s.kernel.slots.get_mut(&ACCOUNT);
    account.attempt += 1;
    account.attempt
}

fn current(s: &App, attempt: u64) -> bool {
    s.kernel.slots.untracked(&ACCOUNT).attempt == attempt
}

/// Signs this app's server in. The server keeps the sign-in; the password goes no further.
fn enter(s: &mut App, answer: Value) {
    let attempt = next_attempt(s);
    s.job_async(move |srv| async move {
        let entered = match srv.oauth_connect(HITTAB, None, METHOD, Some(&answer)).await {
            Err(why) => Err(why),
            Ok(started) => saved(&srv, &started.attempt).await,
        };
        Box::new(move |s: &mut App, tx: &mut Tx| {
            if entered.is_ok() {
                s.sync_catalogs(None);
                refresh_usage(s);
            }
            if current(s, attempt) {
                dispatch(s, Event::Entered(entered), tx);
            }
        }) as Apply
    });
}

/// Waits for the server to store the sign-in it just made, which takes a moment.
async fn saved(srv: &hittab_kit::client::Server, attempt: &str) -> Result<(), String> {
    for _ in 0..20 {
        match srv.oauth_status(HITTAB, attempt, None).await? {
            AttemptStatus::Complete => return Ok(()),
            AttemptStatus::Failed(why) => return Err(why),
            AttemptStatus::Expired => break,
            AttemptStatus::Pending(_) => hittab_kit::async_task::sleep_async(Duration::from_millis(250)).await,
        }
    }
    Err(t!("rune.account.failed").to_owned())
}

fn read_link(s: &mut App, code: String) {
    let attempt = next_attempt(s);
    s.job_async(move |srv| async move {
        let read = srv
            .call("POST", "/api/experimental/usage/link", Some(json!({ "code": code })))
            .await
            .and_then(|v| v["data"]["email"].as_str().map(str::to_owned).ok_or_else(|| t!("rune.account.failed").to_owned()));
        Box::new(move |s: &mut App, tx: &mut Tx| {
            if current(s, attempt) {
                dispatch(s, Event::LinkRead(read), tx);
            }
        }) as Apply
    });
}

/// Whether the active server can take a request.
fn connected(s: &mut App) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        let active = s.checkout.active_untracked().as_str().to_owned();
        s.live() && crate::deep_links::ready_servers(s).contains(&active)
    }
    #[cfg(target_arch = "wasm32")]
    {
        s.live()
    }
}

/// Reads what HitTab offers, now and then, and moves a waiting link on once a server is there.
pub(crate) fn poll(s: &mut App, tx: &mut Tx) -> bool {
    let account = s.kernel.slots.untracked(&ACCOUNT);
    let waiting = matches!(account.state, State::LinkWaiting { .. });
    let active = s.checkout.active_untracked();
    let stale = match &account.welcome {
        Welcome::Unread => true,
        Welcome::Reading(server) => server != active,
        Welcome::Read { server, at, .. } => server != active || *s.clock - at > WELCOME_AGE,
    };
    if !(waiting || stale) || !connected(s) {
        return false;
    }
    if waiting {
        dispatch(s, Event::Ready, tx);
    }
    if stale {
        read_welcome(s);
    }
    waiting
}

/// Reads the offer again, for a page that shows how many places are left.
pub(crate) fn read_welcome(s: &mut App) {
    let server = s.checkout.active_untracked().clone();
    let account = s.kernel.slots.get_mut(&ACCOUNT);
    // What was read stays on screen while it is read again.
    if !matches!(&account.welcome, Welcome::Read { server: was, .. } if *was == server) {
        account.welcome = Welcome::Reading(server.clone());
    } else if let Welcome::Read { at, .. } = &mut account.welcome {
        *at = *s.clock;
    }
    s.job_async(move |srv| async move {
        let offer = srv.call("GET", "/api/experimental/usage/welcome", None).await.ok().and_then(|v| Offer::deserialize(&v["data"]).ok());
        Box::new(move |s: &mut App, tx: &mut Tx| {
            tx.instant();
            let at = *s.clock;
            s.kernel.slots.get_mut(&ACCOUNT).welcome = Welcome::Read { server, at, offer };
        }) as Apply
    });
}
