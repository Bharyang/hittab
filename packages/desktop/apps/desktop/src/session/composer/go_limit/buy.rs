//! Buying more usage from the out-of-usage card: a reset or a larger plan, charged to the card
//! the workspace saved (`GET /api/experimental/usage/limits` `billing`,
//! `POST /api/experimental/usage/purchase`).

use std::time::Duration;

use hittab_i18n::t;
use hittab_kit::client::browser_rpc::uuid_v4;
use hittab_kit::servers::ServerKey;
use rune::Tx;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::App;
use crate::jobs::Apply;
use crate::servers::runtime::same_peer_key;

use super::{Event as TrayEvent, GO_LIMIT, State, dispatch};

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Reset {
    pub cents: i64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Upgrade {
    pub id: String,
    pub name: String,
    pub cents: i64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Plan {
    pub id: String,
    pub name: String,
}

/// A plan on sale: its monthly price, and what moving to it costs today when it can be bought.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Sale {
    pub id: String,
    pub name: String,
    pub price: i64,
    pub cents: Option<i64>,
}

/// An amount of credit on sale, and what is left of it after the card fee.
#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Credit {
    pub cents: i64,
    pub get: i64,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
pub struct Card {
    pub brand: String,
    pub last4: String,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
    pub plan: Option<Plan>,
    #[serde(default)]
    pub plans: Vec<Sale>,
    pub reset: Option<Reset>,
    pub upgrade: Option<Upgrade>,
    pub card: Option<Card>,
    /// Free or bought credit left, in cents.
    #[serde(default)]
    pub credit: Option<i64>,
    #[serde(default)]
    pub credits: Vec<Credit>,
    /// Credit pays exactly what the AI companies charge.
    #[serde(default)]
    pub at_cost: bool,
    pub can_buy: bool,
    pub test: bool,
    pub url: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Want {
    Reset,
    /// The next larger plan.
    Upgrade,
    Plan(String),
    /// Credit, by its price in cents.
    Credit(i64),
}

/// One press of a buy button. Sending it again never charges again.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Order {
    pub want: Want,
    request: String,
    item: Option<String>,
    cents: i64,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub enum Buy {
    /// Nothing is sold here, so the card keeps the links the refusal came with.
    #[default]
    None,
    Loading,
    Ready(Offer),
    /// The page for saving a card is open in the browser.
    SavingCard(Offer),
    Charging(Offer, Order),
    Declined(Offer, String),
    /// No answer came, or the bank is still deciding; asking again repeats the same order.
    Unsure(Offer, Order),
}

pub enum Event {
    Load,
    Loaded(Option<Offer>),
    Press(Want),
    /// Saves a card, or another one.
    Card,
    CardFailed(String),
    CheckAgain,
    Answered { request: String, answer: Answer },
}

pub enum Answer {
    Paid,
    Unsure,
    NoCard,
    Declined(String),
}

#[derive(Debug, PartialEq, Eq)]
pub enum Effect {
    Read,
    Send(Order),
    /// Asks for the card company's page, which then opens.
    AddCard,
    Paid,
}

pub fn step(state: &mut Buy, event: Event) -> Option<Effect> {
    match (std::mem::take(state), event) {
        (Buy::None | Buy::Loading, Event::Load) | (Buy::SavingCard(_), Event::CheckAgain) => {
            *state = Buy::Loading;
            Some(Effect::Read)
        }
        (Buy::Loading, Event::Loaded(offer)) => {
            *state = offer.map_or(Buy::None, Buy::Ready);
            None
        }
        (Buy::Ready(offer) | Buy::Declined(offer, _), Event::Press(want)) => {
            if offer.card.is_none() {
                *state = Buy::SavingCard(offer);
                return Some(Effect::AddCard);
            }
            let order = match &want {
                Want::Reset => offer.reset.as_ref().map(|r| (None, r.cents)),
                Want::Upgrade => offer.upgrade.as_ref().map(|u| (Some(u.id.clone()), u.cents)),
                Want::Credit(cents) => offer.credits.iter().find(|c| c.cents == *cents).map(|c| (Some(c.cents.to_string()), c.cents)),
                Want::Plan(id) => offer.plans.iter().find(|p| p.id == *id).and_then(|p| Some((Some(p.id.clone()), p.cents?))),
            };
            let Some((item, cents)) = order else {
                *state = Buy::Ready(offer);
                return None;
            };
            let order = Order { want, request: uuid_v4(), item, cents };
            *state = Buy::Charging(offer, order.clone());
            Some(Effect::Send(order))
        }
        (Buy::Ready(offer) | Buy::Declined(offer, _), Event::Card) => {
            *state = Buy::SavingCard(offer);
            Some(Effect::AddCard)
        }
        (Buy::SavingCard(offer), Event::CardFailed(why)) => {
            *state = Buy::Declined(offer, why);
            None
        }
        (Buy::Unsure(offer, order), Event::CheckAgain) => {
            *state = Buy::Charging(offer, order.clone());
            Some(Effect::Send(order))
        }
        (Buy::Charging(offer, order), Event::Answered { request, answer }) if order.request == request => match answer {
            Answer::Paid => Some(Effect::Paid),
            Answer::Unsure => {
                *state = Buy::Unsure(offer, order);
                None
            }
            Answer::NoCard => {
                *state = Buy::SavingCard(offer);
                Some(Effect::AddCard)
            }
            Answer::Declined(why) => {
                *state = Buy::Declined(offer, why);
                None
            }
        },
        (was, _) => {
            *state = was;
            None
        }
    }
}

/// The server whose card is showing, which is the one that reads the offer and takes the order.
fn shown_server(s: &App) -> Option<ServerKey> {
    let State::Shown(shown) = &s.kernel.slots.untracked(&GO_LIMIT).state else { return None };
    same_peer_key(&shown.server, s.checkout.active_untracked()).then(|| shown.server.clone())
}

pub(super) fn send(s: &mut App, event: Event, tx: &mut Tx) {
    let effect = step(&mut s.kernel.slots.get_mut(&GO_LIMIT).buy, event);
    run(s, effect, tx);
}

/// Reads what can be bought as the card opens.
pub(super) fn load(s: &mut App) {
    if s.live() && step(&mut s.kernel.slots.get_mut(&GO_LIMIT).buy, Event::Load) == Some(Effect::Read) {
        read(s, send);
    }
}

fn run(s: &mut App, effect: Option<Effect>, tx: &mut Tx) {
    match effect {
        None => {}
        Some(Effect::Read) => read(s, send),
        Some(Effect::AddCard) => card_page(s, send),
        Some(Effect::Send(order)) => charge(s, order, send),
        Some(Effect::Paid) => {
            let server = shown_server(s);
            // A chat that stopped for good is picked up again; a waiting one notices by itself.
            let stopped = matches!(&s.kernel.slots.untracked(&GO_LIMIT).state, State::Shown(shown) if !shown.limit.waits);
            dispatch(s, TrayEvent::Dismiss);
            if stopped {
                super::trial::carry_on(s, tx);
            }
            crate::status_toast::succeed(s, t!("rune.buy.paid.title"), t!("rune.buy.paid.description"));
            if let Some(server) = server {
                hittab_feature_settings::pages::go_usage::invalidate(s, &server);
            }
        }
    }
}

/// Where an answer goes: the out-of-usage card, or the account window.
pub(crate) type Send = fn(&mut App, Event, &mut Tx);

pub(crate) fn card_page(s: &mut App, send: Send) {
    s.job_async(move |srv| async move {
        let page = srv.call("POST", "/api/experimental/usage/card", None).await;
        let page = page.and_then(|v| v["data"]["url"].as_str().map(str::to_owned).ok_or_else(|| t!("rune.account.failed").to_owned()));
        Box::new(move |s: &mut App, tx: &mut Tx| match page {
            Ok(url) => {
                crate::open_in::open_external(tx, &url);
            }
            Err(why) => send(s, Event::CardFailed(why), tx),
        }) as Apply
    });
}

pub(crate) fn read(s: &mut App, send: Send) {
    s.job_async(move |srv| async move {
        let answer = srv.call("GET", "/api/experimental/usage/limits", None).await.ok();
        let offer = answer.and_then(|v| Offer::deserialize(&v["data"]["billing"]).ok());
        Box::new(move |s: &mut App, tx: &mut Tx| {
            tx.instant();
            send(s, Event::Loaded(offer), tx);
        }) as Apply
    });
}

pub(crate) fn charge(s: &mut App, order: Order, send: Send) {
    let kind = match order.want {
        Want::Reset => "reset",
        Want::Upgrade | Want::Plan(_) => "plan",
        Want::Credit(_) => "credit",
    };
    let mut body = json!({ "kind": kind, "cents": order.cents, "request": order.request });
    if let Some(item) = order.item {
        body["item"] = item.into();
    }
    let request = order.request;
    s.job_async(move |srv| async move {
        let sent = srv.call_within("POST", "/api/experimental/usage/purchase", Some(body), Duration::from_secs(75)).await;
        let answer = sent.map_or(Answer::Unsure, |v| answer(&v["data"]));
        Box::new(move |s: &mut App, tx: &mut Tx| {
            tx.instant();
            send(s, Event::Answered { request, answer }, tx);
        }) as Apply
    });
}

fn answer(data: &Value) -> Answer {
    match data["status"].as_str() {
        Some("paid") => Answer::Paid,
        Some("card") => Answer::NoCard,
        Some("declined") => Answer::Declined(data["message"].as_str().unwrap_or(t!("rune.buy.declined")).to_owned()),
        _ => Answer::Unsure,
    }
}
