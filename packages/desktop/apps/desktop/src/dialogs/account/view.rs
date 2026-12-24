//! Drawing of the account window ([`super`]).

use hittab_i18n::t;
use hittab_ui::widgets::{DialogKind, DialogSize, Fit, button, dialog_card, dialog_window, sized_modal};
use rune::{Cx, El, TextStyle, Tx, col, row, spacer, text};
use rune_kit::{ButtonVariant, TextInput};

use super::{ACCOUNT, Event, State, Status, close, dispatch, email, gives_credit, offer, pay};
use crate::App;
use crate::go_limit::buy::{self, Buy, Want};
use crate::palette::{Pal, kit};

const TITLE: TextStyle = TextStyle::new(15.0, 600.0).lh(20.0);
pub(super) const LABEL: TextStyle = TextStyle::new(13.0, 530.0).lh(16.0);
pub(super) const BODY: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0);

/// An amount of cents, `$50,000` or `$81.50`.
pub(super) fn money(cents: i64) -> String {
    let digits = (cents / 100).to_string();
    let mut whole = String::new();
    for (at, digit) in digits.chars().enumerate() {
        if at > 0 && (digits.len() - at).is_multiple_of(3) {
            whole.push(',');
        }
        whole.push(digit);
    }
    if cents % 100 == 0 { format!("${whole}") } else { format!("${whole}.{:02}", cents % 100) }
}

pub(super) fn words(p: &Pal, body: impl Into<String>) -> El {
    text(body.into()).font(BODY).color(p.muted).wrap().w_full()
}

pub(super) fn alert(p: &Pal, why: &str) -> El {
    text(why.to_owned()).key("account-error").role("alert").font(BODY).color(p.danger).wrap().w_full()
}

pub(super) fn labelled(p: &Pal, name: &str, field: El) -> El {
    col().w_full().gap(8.0).child(text(name.to_owned()).font(LABEL).color(p.text)).child(field)
}

fn press(p: &Pal, key: &str, label: impl Into<String>, variant: ButtonVariant, busy: bool, on: impl Fn(&mut App, &mut Tx) + 'static) -> El {
    button(label.into(), variant).disabled(busy).on_press(on).build(&kit(p)).key(key.to_owned())
}

pub(crate) fn view(s: &App, p: &Pal, cx: &Cx<App>) -> Vec<El> {
    let account = s.kernel.slots.get(&ACCOUNT);
    let (title, body, footer) = match &account.state {
        State::Closed => return Vec::new(),
        State::Form { create, status } => form(s, p, *create, status),
        State::LinkWaiting { .. } | State::LinkChecking { .. } => {
            (t!("rune.account.link.title").to_owned(), vec![words(p, t!("common.loading"))], vec![cancel(p)])
        }
        State::LinkAsking { email, status, .. } => link(p, email, status),
        State::LinkFailed(why) => (
            t!("rune.account.link.title").to_owned(),
            vec![alert(p, why)],
            vec![cancel(p), press(p, "account-form", t!("rune.account.signIn"), ButtonVariant::Contrast, false, |s, tx| {
                dispatch(s, Event::Show { signed_in: false, create: false }, tx);
            })],
        ),
        State::Open => (t!("rune.profile.account").to_owned(), signed_in(s, p, &account.buy), signed_in_footer(p)),
    };
    let card = dialog_card(p, DialogKind::Form)
        .key("account-card")
        .label(title.clone())
        .clip_soft(0.0)
        .modal_tx(true, |s: &mut App, tx: &mut Tx| close(s, tx))
        .child(
            col().key("account-body").w_full().min_w(0.0).padding(20.0).gap(16.0)
                .child(text(title).role("heading").level(2).font(TITLE).color(p.text).wrap().w_full())
                .children(body),
        )
        .child(row().key("account-footer").w_full().px(20.0).pb(20.0).gap(8.0).child(spacer()).children(footer));
    sized_modal("account", p, DialogSize::Normal, Fit::Content, dialog_window(cx, s.effective_zoom()), card)
}

fn cancel(p: &Pal) -> El {
    press(p, "account-cancel", t!("common.cancel"), ButtonVariant::Neutral, false, close)
}

fn submit(s: &mut App, tx: &mut Tx) {
    let account = s.kernel.slots.untracked(&ACCOUNT);
    if !account.email.text.trim().is_empty() && !account.password.is_empty() {
        dispatch(s, Event::Submit, tx);
    }
}

fn form(s: &App, p: &Pal, create: bool, status: &Status) -> (String, Vec<El>, Vec<El>) {
    let account = s.kernel.slots.get(&ACCOUNT);
    let busy = *status == Status::Sending;
    let k = &kit(p);
    let credit = offer(s).filter(|_| create && gives_credit(s)).map(|o| o.credit);
    let title = match credit {
        Some(_) => t!("rune.account.free.title").to_owned(),
        None if create => t!("rune.account.create.title").to_owned(),
        None => t!("rune.account.signIn.title").to_owned(),
    };
    let address = TextInput::new(&account.email)
        .large()
        .width(None)
        .placeholder("you@example.com")
        .label(t!("rune.account.email"))
        .selection_style(p.field_selection)
        .disabled(busy)
        .on_edit(|s: &mut App| &mut s.kernel.slots.get_mut(&ACCOUNT).email)
        .on_submit(submit)
        .build(k)
        .key("account-email");
    let password = crate::servers::dialog::secret_field(
        k,
        p.field_selection,
        &account.password,
        t!("rune.account.password"),
        "",
        busy,
        "account-password",
        |s| &mut s.kernel.slots.get_mut(&ACCOUNT).password,
        |_, _| {},
        submit,
    );
    let mut body = vec![];
    if credit.is_some() {
        body.push(words(p, t!("rune.account.free.body")));
    }
    body.push(labelled(p, t!("rune.account.email"), address));
    body.push(labelled(p, t!("rune.account.password"), password));
    if let Status::Failed(why) = status {
        body.push(alert(p, why));
    }
    // A server that takes no new accounts offers none.
    let signups = offer(s).is_none_or(|o| o.signups);
    let forgot = (!create).then(|| {
        press(p, "account-forgot", t!("rune.account.forgot"), ButtonVariant::GhostMuted, busy, |_, tx| {
            crate::open_in::open_external(tx, "https://hittab.com/console/forgot");
        })
    });
    if !signups {
        body.push(words(p, t!("rune.account.closed")));
    }
    let other = (create || signups).then(|| {
        let label = if create { t!("rune.account.have") } else { t!("rune.account.create") };
        press(p, "account-switch", label, ButtonVariant::GhostMuted, busy, move |s, tx| dispatch(s, Event::Switch { create: !create }, tx))
    });
    body.push(
        row().w_full().ml(-11.0).gap(4.0).wrap().children(other).children(forgot).child(press(p, "account-browser", t!("rune.account.browser"), ButtonVariant::GhostMuted, busy, |s, tx| {
            close(s, tx);
            s.open_connect_browser(tx);
        })),
    );
    let label = match (busy, create) {
        (true, _) => t!("rune.account.sending"),
        (false, true) => t!("rune.account.create"),
        (false, false) => t!("rune.account.signIn"),
    };
    let ready = !account.email.text.trim().is_empty() && !account.password.is_empty();
    (title, body, vec![cancel(p), press(p, "account-submit", label, ButtonVariant::Contrast, busy || !ready, submit)])
}

fn link(p: &Pal, email: &str, status: &Status) -> (String, Vec<El>, Vec<El>) {
    let busy = *status == Status::Sending;
    let mut body = vec![words(p, t!("rune.account.link.body"))];
    if let Status::Failed(why) = status {
        body.push(alert(p, why));
    }
    let label = if busy { t!("rune.account.sending") } else { t!("rune.account.signIn") };
    let yes = press(p, "account-link-yes", label, ButtonVariant::Contrast, busy, |s, tx| dispatch(s, Event::Submit, tx));
    // Cancel has the focus, so a link can't sign anyone in on a stray Enter.
    (t!("rune.account.link.ask", email = email), body, vec![cancel(p).autofocus(), yes])
}

fn signed_in_footer(p: &Pal) -> Vec<El> {
    vec![
        press(p, "account-switch-account", t!("rune.account.switch"), ButtonVariant::GhostMuted, false, |s, tx| {
            close(s, tx);
            s.open_connect_accounts(super::HITTAB, false, tx);
        }),
        press(p, "account-close", t!("common.close"), ButtonVariant::Neutral, false, close),
    ]
}

/// A name over its detail, and what can be done about it.
fn line(p: &Pal, key: String, name: String, detail: String, action: Option<El>) -> El {
    row().key(key).w_full().gap(12.0).py(10.0).center_y()
        .child(
            col().grow(1.0).shrink().min_w(0.0).gap(2.0)
                .child(text(name).font(LABEL).color(p.text).wrap())
                .child(text(detail).font(BODY).color(p.muted).wrap()),
        )
        .children(action)
}

fn signed_in(s: &App, p: &Pal, state: &Buy) -> Vec<El> {
    let mut out = vec![words(p, email(s).unwrap_or_default())];
    let check = |label: &str| press(p, "account-check", label.to_owned(), ButtonVariant::Contrast, false, |s, tx| pay(s, buy::Event::CheckAgain, tx));
    match state {
        Buy::None => out.push(words(p, t!("rune.account.noPlans"))),
        Buy::Loading => out.push(words(p, t!("common.loading"))),
        Buy::SavingCard(_) => out.extend([words(p, t!("rune.buy.cardSaving")), row().child(check(t!("rune.buy.cardSaved")))]),
        Buy::Charging(..) => out.push(words(p, t!("rune.buy.charging"))),
        Buy::Unsure(..) => out.extend([words(p, t!("rune.buy.unsure")), row().child(check(t!("rune.buy.checkAgain")))]),
        Buy::Ready(offer) => out.push(money_list(p, offer)),
        Buy::Declined(offer, why) => out.extend([alert(p, why), money_list(p, offer)]),
    }
    out
}

fn money_list(p: &Pal, offer: &buy::Offer) -> El {
    let plan = offer.plan.as_ref().map_or_else(|| t!("rune.account.plan.none").to_owned(), |plan| plan.name.clone());
    let card = offer.card.as_ref().map_or_else(
        || t!("rune.account.card.none").to_owned(),
        |card| t!("rune.account.card.saved", brand = card.brand, last4 = card.last4),
    );
    let card_label = if offer.card.is_some() { t!("rune.account.card.change") } else { t!("rune.account.card.add") };
    let card_button = offer.can_buy.then(|| press(p, "account-card-add", card_label, ButtonVariant::Neutral, false, |s, tx| pay(s, buy::Event::Card, tx)));
    let mut rows = vec![
        line(p, "account-plan".into(), t!("rune.account.plan").into(), plan, None),
        line(p, "account-card-line".into(), t!("rune.account.card").into(), card, card_button),
    ];
    if let Some(cents) = offer.credit.filter(|cents| *cents > 0) {
        rows.insert(1, line(p, "account-credit".into(), t!("rune.account.credit").into(), t!("rune.account.credit.left", amount = money(cents)), None));
    }
    for item in &offer.plans {
        let mine = offer.plan.as_ref().is_some_and(|plan| plan.id == item.id);
        let detail = t!("rune.account.plan.price", price = money(item.price));
        let id = item.id.clone();
        let buy = item.cents.filter(|_| offer.can_buy).map(|cents| {
            press(p, &format!("account-buy-{id}"), t!("rune.account.plan.buy", price = money(cents)), ButtonVariant::Contrast, false, move |s, tx| {
                pay(s, buy::Event::Press(Want::Plan(id.clone())), tx);
            })
        });
        let detail = if mine { format!("{detail} · {}", t!("rune.account.plan.yours")) } else { detail };
        rows.push(line(p, format!("account-plan-{}", item.id), item.name.clone(), detail, buy));
    }
    let n = rows.len();
    let mut list = col().key("account-money").w_full().min_w(0.0);
    for (at, el) in rows.into_iter().enumerate() {
        list = list.child(el);
        if at + 1 < n {
            list = list.child(rune::hairline(p.border).w_full());
        }
    }
    let fine = match &offer.card {
        _ if !offer.can_buy => t!("rune.account.member").to_owned(),
        Some(card) => t!("rune.buy.card", brand = card.brand, last4 = card.last4),
        None => t!("rune.buy.card.none").to_owned(),
    };
    let fine = if offer.test { format!("{fine} {}", t!("rune.buy.test")) } else { fine };
    let all = press(p, "account-all-plans", t!("rune.account.allPlans"), ButtonVariant::GhostMuted, false, |_, tx| {
        crate::open_in::open_external(tx, "https://hittab.com/plans");
    });
    col().w_full().min_w(0.0).gap(12.0).child(list).child(words(p, fine)).child(words(p, t!("rune.account.testing"))).child(row().ml(-11.0).child(all))
}
