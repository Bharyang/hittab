//! Settings › Founding members: one payment that supports HitTab, from the signed-in account.

use hittab_feature_settings::pages::{header, page, section};
use hittab_i18n::t;
use rune::{El, TextEdit, Tx, col, row, text};
use rune_kit::{ButtonVariant, Checkbox, TextInput};
use serde_json::json;

use super::view::{BODY, LABEL, alert, labelled, money, words};
use super::{ACCOUNT, Places, email, offer, read_welcome, signed_out};
use crate::App;
use crate::jobs::Apply;
use crate::palette::{Pal, kit};
use crate::widgets::button;

/// The amounts with a button of their own, in cents.
const AMOUNTS: [i64; 5] = [5_000, 10_000, 25_000, 50_000, 100_000];

#[derive(Default)]
pub(crate) struct Founder {
    pub paying: Paying,
    pub amount: TextEdit,
    pub name: TextEdit,
    /// Whether the name may be shown on the website.
    pub public: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(crate) enum Paying {
    #[default]
    Idle,
    Starting,
    /// The card company's page is open in the browser.
    Page,
    Failed(String),
}

enum Event {
    Pay(i64),
    Started(Result<String, String>),
    Done,
}

#[derive(Debug, PartialEq, Eq)]
enum Effect {
    Start(i64),
    Open(String),
    Refresh,
}

fn step(state: &mut Paying, event: Event) -> Option<Effect> {
    match (std::mem::take(state), event) {
        (Paying::Idle | Paying::Failed(_), Event::Pay(cents)) => {
            *state = Paying::Starting;
            Some(Effect::Start(cents))
        }
        (Paying::Starting, Event::Started(Ok(url))) => {
            *state = Paying::Page;
            Some(Effect::Open(url))
        }
        (Paying::Starting, Event::Started(Err(why))) => {
            *state = Paying::Failed(why);
            None
        }
        (Paying::Page, Event::Done) => Some(Effect::Refresh),
        (was, _) => {
            *state = was;
            None
        }
    }
}

fn dispatch(s: &mut App, event: Event, tx: &mut Tx) {
    tx.instant();
    let founder = &mut s.kernel.slots.get_mut(&ACCOUNT).founder;
    match step(&mut founder.paying, event) {
        None => {}
        Some(Effect::Start(cents)) => {
            let body = json!({ "cents": cents, "name": founder.name.text.trim(), "public": founder.public });
            s.job_async(move |srv| async move {
                let started = srv.call_within("POST", "/api/experimental/usage/support", Some(body), std::time::Duration::from_secs(45)).await;
                let started = started.and_then(|v| v["data"]["url"].as_str().map(str::to_owned).ok_or_else(|| t!("rune.account.failed").to_owned()));
                Box::new(move |s: &mut App, tx: &mut Tx| dispatch(s, Event::Started(started), tx)) as Apply
            });
        }
        Some(Effect::Open(url)) => {
            crate::open_in::open_external(tx, &url);
        }
        Some(Effect::Refresh) => read_welcome(s),
    }
}

/// What was typed as an amount of dollars, in cents.
fn typed(amount: &str) -> Option<i64> {
    let dollars: f64 = amount.trim().trim_start_matches('$').replace(',', "").parse().ok()?;
    (dollars.is_finite() && dollars > 0.0 && dollars < 10_000_000.0).then(|| (dollars * 100.0).round() as i64)
}

pub(crate) fn view(s: &App, p: &Pal) -> El {
    let body = match offer(s).map(|o| o.founders) {
        None => words(p, t!("rune.founders.unread")),
        Some(Some(places)) if places.open && places.left > 0 => join(s, p, places),
        Some(Some(places)) if places.open => words(p, t!("rune.founders.full", places = places.places)),
        Some(_) => words(p, t!("rune.founders.soon")),
    };
    page(p, "settings-founders-page", header(p, t!("rune.founders.title"), t!("rune.founders.description")), body)
}

fn join(s: &App, p: &Pal, places: Places) -> El {
    let k = &kit(p);
    let left = text(t!("rune.founders.left", left = places.left, places = places.places)).font(LABEL).color(p.accent);
    let benefits = [
        t!("rune.founders.benefit.member", amount = money(places.minimum)),
        t!("rune.founders.benefit.logo", amount = money(places.logo)),
        t!("rune.founders.benefit.use").to_owned(),
    ];
    let get = col().w_full().gap(6.0).children(benefits.map(|b| text(b).font(BODY).color(p.text).wrap().w_full()));
    let pay = col().w_full().gap(16.0).child(left).children(ways_to_pay(s, p, k, places));
    col().w_full().gap(32.0)
        .child(section(p, "founders-get", Some(t!("rune.founders.get")), get))
        .child(section(p, "founders-pay", Some(t!("rune.founders.join")), pay))
        .child(words(p, t!("rune.founders.fine")))
}

fn ways_to_pay(s: &App, p: &Pal, k: &rune_kit::Kit, places: Places) -> Vec<El> {
    let founder = &s.kernel.slots.get(&ACCOUNT).founder;
    if email(s).is_none() {
        let sign_in = button(t!("rune.account.signInOrCreate"), ButtonVariant::Contrast)
            .disabled(!signed_out(s))
            .on_press(|s: &mut App, tx: &mut Tx| super::open(s, tx))
            .build(k)
            .key("founders-sign-in");
        return vec![words(p, t!("rune.founders.signIn")), row().child(sign_in)];
    }
    if founder.paying == Paying::Page {
        let done = button(t!("rune.founders.done"), ButtonVariant::Contrast)
            .on_press(|s: &mut App, tx: &mut Tx| dispatch(s, Event::Done, tx))
            .build(k)
            .key("founders-done");
        return vec![words(p, t!("rune.founders.page")), row().child(done)];
    }
    let busy = founder.paying == Paying::Starting;
    let amounts = AMOUNTS.into_iter().filter(|cents| (places.minimum..=places.maximum).contains(cents)).map(|cents| {
        button(money(cents), ButtonVariant::Neutral)
            .disabled(busy)
            .on_press(move |s: &mut App, tx: &mut Tx| dispatch(s, Event::Pay(cents), tx))
            .build(k)
            .key(format!("founders-{cents}"))
    });
    let custom = typed(&founder.amount.text).filter(|cents| (places.minimum..=places.maximum).contains(cents));
    let field = |edit: &TextEdit, key: &str, label: &str, placeholder: String, pick: fn(&mut Founder) -> &mut TextEdit| {
        TextInput::new(edit)
            .large()
            .width(None)
            .placeholder(placeholder)
            .label(label.to_owned())
            .selection_style(p.field_selection)
            .disabled(busy)
            .on_edit(move |s: &mut App| pick(&mut s.kernel.slots.get_mut(&ACCOUNT).founder))
            .build(k)
            .key(key.to_owned())
    };
    let amount = field(&founder.amount, "founders-amount", t!("rune.founders.amount"), "$50".to_owned(), |f| &mut f.amount);
    let continue_label = custom.map_or_else(|| t!("rune.founders.continue").to_owned(), |cents| t!("rune.founders.give", amount = money(cents)));
    let go = button(continue_label, ButtonVariant::Contrast)
        .disabled(busy || custom.is_none())
        .on_press(move |s: &mut App, tx: &mut Tx| {
            if let Some(cents) = custom {
                dispatch(s, Event::Pay(cents), tx);
            }
        })
        .build(k)
        .key("founders-continue");
    let name = field(&founder.name, "founders-name", t!("rune.founders.name"), String::new(), |f| &mut f.name);
    let public = founder.public;
    let show = Checkbox::new(public)
        .label(t!("rune.founders.public"))
        .on_toggle_tx(move |s: &mut App, tx: &mut Tx| {
            tx.instant();
            s.kernel.slots.get_mut(&ACCOUNT).founder.public = !public;
        })
        .build(k);
    let range = t!("rune.founders.range", minimum = money(places.minimum), maximum = money(places.maximum));
    let mut out = vec![
        labelled(p, t!("rune.founders.name"), name.max_w(360.0)),
        show,
        row().w_full().gap(8.0).wrap().children(amounts),
        labelled(p, t!("rune.founders.amount"), row().w_full().max_w(360.0).gap(8.0).center_y().child(amount.grow(1.0).shrink()).child(go)),
        words(p, range),
    ];
    if let Paying::Failed(why) = &founder.paying {
        out.push(alert(p, why));
    }
    out
}
