//! The HitTab account, all inside the app: signing in or creating an account with an email and
//! password, or through the browser with nothing to type, the plan, the saved card and the plans on
//! sale, and founding membership (Settings › Founding members, [`founders`]).
//!
//! Card numbers are only ever typed on the card company's own page, which opens in the browser.

pub(crate) mod founders;
mod view;

use hittab_i18n::t;
use hittab_kernel::Slot;
use hittab_kit::integration::{AttemptStatus, Authorization};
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
/// What the server names the connection of a try without an account.
const TRIAL: &str = "Free try";
/// Tells this computer from others that try HitTab. It is random and says nothing about it.
#[cfg(not(target_arch = "wasm32"))]
const COMPUTER: (&str, &str) = ("hittab.settings", "trialComputer");
/// How often the browser sign-in is looked at, and for how long at most (the server gives up sooner).
const LOOK_EVERY: Duration = Duration::from_secs(1);
const LOOKS: usize = 45 * 60;
/// How long the website's offer is taken as current, in seconds.
const WELCOME_AGE: f64 = 600.0;
/// How long until asking again when HitTab couldn't be reached: a first launch may still be coming online.
const RETRY_AGE: f64 = 20.0;
/// Wakes an idle window for that (`b"acct_wel"`).
const RETRY_WAKE: rune::WakeKey = rune::WakeKey::new(0x6163_6374_5f77_656c);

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
    /// Until when HitTab's AI may still be on its way, by the window's clock.
    ai_due: f64,
    /// The try without an account was asked to go away.
    dropped: bool,
    /// The browser sign-in the server is waiting on, to call off when the window closes.
    waiting_on: Option<String>,
    /// The last thing asked of the server; an answer to anything older is ignored.
    attempt: u64,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) enum State {
    #[default]
    Closed,
    Form { create: bool, status: Status },
    /// The browser is to sign in, once a server is connected and it is known who is signed in.
    BrowserSoon,
    /// Whoever is signed in on the website, in the browser, is being signed in here. `page` is the
    /// address, once the server gave one. Nobody is asked here: the account is the browser's own, so
    /// a link from elsewhere can't put someone's work in another account.
    Browser { page: Option<String> },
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
    /// Sign in through the browser: the website's "Open HitTab" link, or a button here.
    Browser,
    Ready,
    Page(String),
    Entered(Result<(), String>),
    Close,
}

#[derive(Debug, PartialEq, Eq)]
pub(crate) enum Effect {
    SignIn { create: bool },
    StartBrowser,
    OpenPage(String),
    /// The browser signed in, so the window is done.
    Greet,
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
        (State::Browser { page }, Event::Browser) => {
            *state = State::Browser { page: page.clone() };
            page.map(Effect::OpenPage)
        }
        (_, Event::Browser) => {
            *state = State::BrowserSoon;
            None
        }
        (State::BrowserSoon, Event::Ready) => {
            *state = State::Browser { page: None };
            Some(Effect::StartBrowser)
        }
        (State::Browser { .. }, Event::Page(page)) => {
            *state = State::Browser { page: Some(page.clone()) };
            Some(Effect::OpenPage(page))
        }
        (State::Browser { .. }, Event::Entered(Ok(()))) => Some(Effect::Greet),
        // The form is the way in that needs no browser.
        (State::Browser { .. }, Event::Entered(Err(why))) => {
            *state = State::Form { create: false, status: Status::Failed(why) };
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
        (State::Form { status: Status::Sending, .. }, Event::Entered(Ok(()))) => {
            *state = State::Open;
            Some(Effect::Load)
        }
        (State::Form { create, status: Status::Sending }, Event::Entered(Err(why))) => {
            *state = State::Form { create, status: Status::Failed(why) };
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

/// The keys and subscriptions of the person's own that are connected, by name.
pub(crate) fn own_ai(s: &App) -> Vec<String> {
    let all = integrations(s).unwrap_or_default();
    all.iter().filter(|i| i.id != HITTAB && !i.accounts().is_empty()).map(|i| i.name.clone()).collect()
}

/// Whether the server's HitTab sign-in has loaded. A server that just started lists it a moment later than others.
pub(crate) fn listed(s: &App) -> bool {
    integrations(s).is_some_and(|all| all.iter().any(|i| i.id == HITTAB))
}

/// Signed out for certain, not merely still reading.
pub(crate) fn signed_out(s: &App) -> bool {
    listed(s) && email(s).is_none()
}

/// The signed-in account's name. One whose sign-in has ended is signed out, so the form is offered again.
pub(crate) fn email(s: &App) -> Option<String> {
    integrations(s)?.iter().find(|i| i.id == HITTAB)?.accounts().iter().find(|c| c.status.is_none() && c.label != TRIAL).map(|c| c.label.clone())
}

/// The stored try without an account, by its ID.
fn trial(s: &App) -> Option<String> {
    integrations(s)?.iter().find(|i| i.id == HITTAB)?.accounts().iter().find(|c| c.label == TRIAL).map(|c| c.id.clone())
}

/// Whether HitTab's AI is being tried without an account.
pub(crate) fn trying(s: &App) -> bool {
    email(s).is_none() && trial(s).is_some()
}

/// Whether there is no AI yet, but the try without an account or a new sign-in is about to bring one.
pub(crate) fn ai_coming(s: &App) -> bool {
    *s.clock < s.kernel.slots.untracked(&ACCOUNT).ai_due && s.composer_ext.pickers.fallback_model_ref().is_none()
}

/// Connects a short try of HitTab's AI, or does `instead` when this computer can't have one.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn start_trial(s: &mut App, instead: fn(&mut App, &mut Tx)) {
    let computer = crate::storage::json(COMPUTER.0, COMPUTER.1).and_then(|v| v.as_str().map(str::to_owned)).unwrap_or_else(|| {
        let new = hittab_kit::client::browser_rpc::uuid_v4();
        crate::storage::set_json(COMPUTER.0, COMPUTER.1, &Value::String(new.clone()));
        new
    });
    s.kernel.slots.get_mut(&ACCOUNT).ai_due = *s.clock + 30.0;
    s.job_async(move |srv| async move {
        let entered = match begin(&srv, &json!({ "trial": computer })).await {
            Err(why) => Err(why),
            Ok(started) => saved(&srv, &started.attempt, Duration::from_millis(250), 20).await,
        };
        Box::new(move |s: &mut App, tx: &mut Tx| {
            // Its model is listed a moment later.
            s.kernel.slots.get_mut(&ACCOUNT).ai_due = if entered.is_ok() { *s.clock + 10.0 } else { 0.0 };
            match entered {
                Ok(()) => s.sync_catalogs(None),
                Err(_) if email(s).is_none() => instead(s, tx),
                Err(_) => {}
            }
        }) as Apply
    });
}

/// Someone who signed in needs the try no more.
fn drop_trial(s: &mut App) {
    let Some(id) = trial(s).filter(|_| email(s).is_some()) else { return };
    if std::mem::replace(&mut s.kernel.slots.get_mut(&ACCOUNT).dropped, true) {
        return;
    }
    s.job_async(move |srv| async move {
        let removed = srv.credential_remove(&id).await.is_ok();
        Box::new(move |s: &mut App, _: &mut Tx| {
            if removed {
                s.sync_catalogs(None);
            }
        }) as Apply
    });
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

/// Signs in through the browser now, also to add another account.
pub(crate) fn use_browser(s: &mut App, tx: &mut Tx) {
    dispatch(s, Event::Browser, tx);
    dispatch(s, Event::Ready, tx);
}

pub(crate) fn dispatch(s: &mut App, event: Event, tx: &mut Tx) {
    tx.instant();
    let account = s.kernel.slots.get_mut(&ACCOUNT);
    let effect = step(&mut account.state, event);
    if !matches!(account.state, State::Form { .. }) {
        account.password.clear_and_hide();
    }
    if !matches!(account.state, State::Browser { .. })
        && let Some(waiting) = account.waiting_on.take()
    {
        call_off(s, waiting);
    }
    match effect {
        None => {}
        Some(Effect::SignIn { create }) => {
            let account = s.kernel.slots.get_mut(&ACCOUNT);
            let email = account.email.text.trim().to_owned();
            let password = account.password.expose_secret(str::to_owned);
            enter(s, json!({ "email": email, "password": password, "create": create }));
        }
        Some(Effect::StartBrowser) => start_browser(s),
        Some(Effect::OpenPage(page)) => {
            crate::open_in::open_external(tx, &page);
        }
        Some(Effect::Greet) => {
            #[cfg(not(target_arch = "wasm32"))]
            rune_notify::bring_to_front();
            hittab_kernel::AppOverlays::on_overlay_closed(s, OVERLAY_ID);
            crate::status_toast::succeed(s, t!("rune.account.done"), t!("rune.account.done.body"));
        }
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
        let entered = match begin(&srv, &answer).await {
            Err(why) => Err(why),
            Ok(started) => saved(&srv, &started.attempt, Duration::from_millis(250), 20).await,
        };
        entered_as(attempt, entered)
    });
}

fn entered_as(attempt: u64, entered: Result<(), String>) -> Apply {
    Box::new(move |s: &mut App, tx: &mut Tx| {
        if entered.is_ok() {
            s.kernel.slots.get_mut(&ACCOUNT).ai_due = *s.clock + 10.0;
            s.sync_catalogs(None);
            refresh_usage(s);
        }
        if current(s, attempt) {
            dispatch(s, Event::Entered(entered), tx);
        }
    })
}

/// Asks the server for a page to open. With both on this computer that page finishes by itself for
/// someone signed in on the website; another computer's server gets a code to approve instead.
fn start_browser(s: &mut App) {
    let attempt = next_attempt(s);
    let here = crate::servers::runtime::is_local_sidecar(s.checkout.active_untracked());
    s.job_async(move |srv| async move {
        let started = begin(&srv, &json!({ "browser": here })).await;
        Box::new(move |s: &mut App, tx: &mut Tx| match started {
            Err(why) if current(s, attempt) => dispatch(s, Event::Entered(Err(why)), tx),
            Err(_) => {}
            Ok(started) if !current(s, attempt) || !is_open(s) => call_off(s, started.attempt),
            Ok(started) => {
                s.kernel.slots.get_mut(&ACCOUNT).waiting_on = Some(started.attempt.clone());
                dispatch(s, Event::Page(started.url), tx);
                s.job_async(move |srv| async move { entered_as(attempt, saved(&srv, &started.attempt, LOOK_EVERY, LOOKS).await) });
            }
        }) as Apply
    });
}

/// Tells the server not to wait for the browser any more.
fn call_off(s: &mut App, waiting: String) {
    s.job_async(move |srv| async move {
        let _ = srv.oauth_cancel(HITTAB, &waiting, None).await;
        Box::new(|_: &mut App, _: &mut Tx| {}) as Apply
    });
}

/// Starts a sign-in once the server has loaded HitTab's: one sent in its first moments would be refused.
async fn begin(srv: &hittab_kit::client::Server, answer: &Value) -> Result<Authorization, String> {
    for _ in 0..40 {
        if srv.integration(HITTAB, None).await.is_ok_and(|i| i.methods.iter().any(|m| m.id.as_deref() == Some(METHOD))) {
            break;
        }
        hittab_kit::async_task::sleep_async(Duration::from_millis(500)).await;
    }
    srv.oauth_connect(HITTAB, None, METHOD, Some(answer)).await
}

/// Waits for the server to store a sign-in.
async fn saved(srv: &hittab_kit::client::Server, attempt: &str, every: Duration, looks: usize) -> Result<(), String> {
    let mut missed = 0;
    for _ in 0..looks {
        let status = match srv.oauth_status(HITTAB, attempt, None).await {
            // One lost answer doesn't end a sign-in that is still going on.
            Err(_) if missed < 5 => {
                missed += 1;
                hittab_kit::async_task::sleep_async(every).await;
                continue;
            }
            read => read?,
        };
        missed = 0;
        match status {
            AttemptStatus::Complete => return Ok(()),
            AttemptStatus::Failed(why) => return Err(why),
            AttemptStatus::Expired => return Err(t!("provider.connect.oauth.expired").to_owned()),
            AttemptStatus::Pending(_) => hittab_kit::async_task::sleep_async(every).await,
        }
    }
    Err(t!("rune.account.failed").to_owned())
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

/// Reads what HitTab offers, now and then, and starts a browser sign-in once a server is there.
pub(crate) fn poll(s: &mut App, tx: &mut Tx) -> bool {
    if !s.kernel.slots.untracked(&ACCOUNT).dropped {
        drop_trial(s);
    }
    let account = s.kernel.slots.untracked(&ACCOUNT);
    let waiting = account.state == State::BrowserSoon;
    let active = s.checkout.active_untracked();
    let stale = match &account.welcome {
        Welcome::Unread => true,
        Welcome::Reading(server) => server != active,
        Welcome::Read { server, at, offer } => server != active || *s.clock - at > if offer.is_some() { WELCOME_AGE } else { RETRY_AGE },
    };
    if !(waiting || stale) || !connected(s) {
        return false;
    }
    if waiting && listed(s) {
        // The website can't tell that the app is signed in already.
        let event = if email(s).is_some() { Event::Show { signed_in: true, create: false } } else { Event::Ready };
        dispatch(s, event, tx);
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
            if offer.is_none() {
                tx.wake_after_key(RETRY_WAKE, Duration::from_secs_f64(RETRY_AGE + 1.0));
            }
            s.kernel.slots.get_mut(&ACCOUNT).welcome = Welcome::Read { server, at, offer };
        }) as Apply
    });
}
