//! View rendering for the HitTab Go usage-limit & subscription-standing composer tray.

use hittab_i18n::t;
use hittab_kit::model::{GoActionKind, GoProduct, GoWindow};
use hittab_ui::focus::FocusExt;
use hittab_ui::palette::Pal;
use hittab_ui::style::{UI, UI_MED, dock_w};
use rune::{Color, El, Icon, LocalTime, Span, Tx, col, icon, row, text};
use rune_theme_opencode::icons as ic;
use session_view::composer::submit_surface;
use session_view::turn_errors::{date_time, month_day, short_time};

use crate::pickers::PickerHost as _;
use crate::App;

use super::buy::{self, Buy, Offer, Want};
use super::{Event, GO_LIMIT, GoNext, GoNextKind, LapsedBody, State, choose_go, dispatch, free_model_key, has_free_model, trial};

/// How far the tray tucks under the composer card (`-mb-3`, `go-limit-tray.tsx:219`).
const TUCK: f32 = 12.0;
/// `min-w-[min(100%,18rem)]` (`go-limit-tray.tsx:227`): 18 rem = 288 pt on desktop widths.
const WRAP_MIN_W: f32 = 288.0;

fn switch_to_free(s: &mut App, tx: &mut Tx) {
    let Some(key) = free_model_key(s) else { return };
    s.apply_selection_for(crate::pickers::Kind::Model, &key);
    dispatch(s, Event::Dismiss);
    tx.instant();
}

fn format_reset(reset_at: Option<i64>, now_ms: i64) -> Option<String> {
    let at = reset_at?;
    let (t, today) = (LocalTime::at(at), LocalTime::at(now_ms));
    let same_day = (t.year, t.month, t.day) == (today.year, today.month, today.day)
        && at - now_ms < 86_400_000;
    let formatted = if same_day { short_time(t) } else { date_time(t) };
    Some(t!("session.goLimit.reset", time = formatted))
}

fn window_label(window: GoWindow) -> &'static str {
    match window {
        GoWindow::FiveHour => t!("session.goLimit.window.fiveHour"),
        GoWindow::Weekly => t!("session.goLimit.window.weekly"),
        GoWindow::Monthly => t!("session.goLimit.window.monthly"),
    }
}

fn action_label(kind: GoActionKind, product: GoProduct) -> String {
    let product = product.plan_name();
    match kind {
        GoActionKind::Renew => t!("session.goAction.renew", product = product),
        GoActionKind::Pay => t!("session.goAction.pay").to_owned(),
        GoActionKind::UpdatePayment => t!("session.goAction.updatePayment").to_owned(),
        GoActionKind::Resume => t!("session.goAction.resume", product = product),
        GoActionKind::ExtraUsage => t!("session.goAction.extraUsage").to_owned(),
        GoActionKind::Upgrade => t!("session.goAction.upgrade").to_owned(),
        GoActionKind::AddBalance => t!("session.goAction.addBalance").to_owned(),
    }
}

fn next_title_and_body(next: &GoNext) -> (String, Option<String>) {
    // Titles name HitTab, as the TUI's notices do; action labels keep short `Go` / `Go Plus` / `Go Teams`.
    let plan = next.product.hittab_name();
    match next.kind {
        GoNextKind::EmptyBalance { go_balance, admin_only } => {
            let title = if go_balance {
                t!("session.goBalance.goTitle")
            } else {
                t!("session.goBalance.title")
            }
            .to_owned();
            let mut parts = Vec::with_capacity(2);
            if go_balance {
                parts.push(t!("session.goBalance.empty"));
            }
            if admin_only {
                parts.push(t!("session.goBalance.ownerOrAdmin"));
            }
            let body = (!parts.is_empty()).then(|| parts.join(" "));
            (title, body)
        }
        GoNextKind::Limit { window, admin_only } => {
            let title = match window {
                Some(w) => t!("session.goLimit.titleWindow", product = plan, name = window_label(w)),
                None => t!("session.goLimit.title").to_owned(),
            };
            let body = admin_only.then(|| t!("session.goLimit.ownerOrAdmin").to_owned());
            (title, body)
        }
        GoNextKind::AccessEnded => (
            t!("session.goAccess.ended", product = plan),
            Some(t!("session.goAccess.unchanged").to_owned()),
        ),
        GoNextKind::AccessLapsed { body_kind } => {
            let body = match body_kind {
                LapsedBody::Pay => Some(t!("session.goAccess.lapsedPay").to_owned()),
                LapsedBody::UpdatePayment => Some(t!("session.goAccess.lapsedUpdatePayment").to_owned()),
                LapsedBody::None => None,
            };
            (t!("session.goAccess.lapsed", product = plan), body)
        }
        GoNextKind::AccessPaused { resumes_at } => match resumes_at {
            Some(at) => (
                t!("session.goAccess.paused", product = plan, date = month_day(LocalTime::at(at))),
                Some(t!("session.goAccess.pausedBody").to_owned()),
            ),
            None => (t!("session.goAccess.pausedUndated", product = plan), None),
        },
        GoNextKind::TrialEnded => (t!("rune.trial.over").to_owned(), None),
        GoNextKind::GoActive => (
            t!("session.goActive.title").to_owned(),
            Some(t!("session.goActive.body").to_owned()),
        ),
    }
}

fn small_button(p: &Pal, key: String, label: String, contrast: bool) -> El {
    let base = row()
        .key(key)
        .role("button")
        .label(label.clone())
        .h(24.0)
        .px(if contrast { 8.0 } else { 6.0 })
        .center()
        .radius(4.0);
    let (styled, color) = if contrast {
        (submit_surface(base, p, true), p.q.submit_text)
    } else {
        (base.hover(p.hover).press(p.pressed), p.faint)
    };
    styled.focus_inset(p).child(text(label).font(UI_MED.features("\"tnum\"")).color(color))
}

/// A gauge at its end.
static GAUGE: Icon = Icon {
    name: "usage-gauge",
    view: 16.0,
    body: r#"<path d="M3.4 12.2A6 6 0 1 1 12.6 12.2M8 8.5L11 5.8" stroke="currentColor" stroke-linecap="round"/>"#,
};

fn price(cents: i64) -> String {
    if cents % 100 == 0 { format!("${}", cents / 100) } else { format!("${}.{:02}", cents / 100, cents % 100) }
}

/// The one that gets most out of the card, in the app's accent.
fn accent_button(p: &Pal, key: &str, label: String) -> El {
    row().key(key.to_owned()).role("button").label(label.clone()).h(24.0).px(10.0).center().radius(6.0)
        .fill(p.bg_accent).hover(p.bg_accent.mix(Color::BLACK, 0.12)).focus_inset(p)
        .child(text(label).font(UI_MED.features("\"tnum\"")).color(Color::WHITE))
}

fn buy_button(p: &Pal, want: Want, label: String, main: bool) -> El {
    let key = match want {
        Want::Reset => "session-buy-reset",
        Want::Upgrade | Want::Plan(_) => "session-buy-upgrade",
        Want::Credit(_) => "session-buy-credit",
    };
    let button = if main { accent_button(p, key, label) } else { small_button(p, key.to_owned(), label, false) };
    button.on_press(move |s: &mut App, tx: &mut Tx| {
        tx.instant();
        buy::send(s, buy::Event::Press(want.clone()), tx);
    })
}

fn check_button(p: &Pal, label: &str) -> El {
    small_button(p, "session-buy-check".to_owned(), label.to_owned(), true).on_press(|s: &mut App, tx: &mut Tx| {
        tx.instant();
        buy::send(s, buy::Event::CheckAgain, tx);
    })
}

/// The buttons and words of a card that sells more usage; none where nothing is sold.
fn buying(p: &Pal, state: &Buy, waits: bool) -> Option<(String, Option<String>, Vec<El>)> {
    let new_chat = small_button(p, "session-buy-new-chat".to_owned(), t!("command.session.new").to_owned(), false)
        .on_press(|s: &mut App, tx: &mut Tx| s.new_draft_tab(tx));
    let own = own_ai_button(p);
    let words = |offer: &Offer| {
        let way = if !offer.can_buy {
            t!("rune.buy.body.member").to_owned()
        } else if offer.reset.is_some() {
            t!("rune.buy.body").to_owned()
        } else {
            t!("rune.buy.body.plan").to_owned()
        };
        if waits { format!("{} {way}", t!("rune.buy.waits")) } else { way }
    };
    let offered = |offer: &Offer| {
        // A waiting chat carries on by itself at the reset, so putting the card away is all there is to do.
        let task = if waits {
            small_button(p, "session-buy-snooze".to_owned(), t!("rune.buy.snooze").to_owned(), false).on_press(|s: &mut App, tx: &mut Tx| {
                dispatch(s, Event::Dismiss);
                tx.instant();
            })
        } else {
            small_button(p, "session-buy-resume".to_owned(), t!("rune.buy.resume").to_owned(), false).on_press(trial::carry_on)
        };
        let mut out = vec![own.clone(), task];
        if offer.can_buy {
            out.extend(offer.credits.first().map(|c| buy_button(p, Want::Credit(c.cents), t!("rune.buy.credit", price = price(c.cents)), offer.reset.is_none() && offer.upgrade.is_none())));
            out.extend(offer.reset.as_ref().map(|r| buy_button(p, Want::Reset, t!("rune.buy.reset", price = price(r.cents)), offer.upgrade.is_none())));
            out.extend(offer.upgrade.as_ref().map(|u| buy_button(p, Want::Upgrade, t!("rune.buy.upgrade", plan = u.name, price = price(u.cents)), true)));
        }
        out
    };
    let fine = |offer: &Offer| {
        let card = match &offer.card {
            _ if !offer.can_buy => return None,
            Some(card) => t!("rune.buy.card", brand = card.brand, last4 = card.last4),
            None => t!("rune.buy.card.none").to_owned(),
        };
        let credit = offer.credits.first().map(|c| t!("rune.buy.credit.gets", price = price(c.cents), left = price(c.get)));
        let cost = offer.at_cost.then(|| t!("rune.buy.atCost").to_owned());
        let test = offer.test.then(|| t!("rune.buy.test").to_owned());
        Some([Some(card), credit, cost, test].into_iter().flatten().collect::<Vec<_>>().join(" "))
    };
    Some(match state {
        Buy::None => return None,
        Buy::Loading => (t!("common.loading").to_owned(), None, vec![new_chat]),
        Buy::Ready(offer) => (words(offer), fine(offer), offered(offer)),
        Buy::Declined(offer, why) => (why.clone(), fine(offer), offered(offer)),
        Buy::SavingCard(_) => (t!("rune.buy.cardSaving").to_owned(), None, vec![check_button(p, t!("rune.buy.cardSaved"))]),
        Buy::Charging(..) => (t!("rune.buy.charging").to_owned(), None, vec![small_button(p, "session-buy-charging".to_owned(), t!("rune.buy.charging").to_owned(), true).disabled(true).opacity(0.6)]),
        Buy::Unsure(..) => (t!("rune.buy.unsure").to_owned(), None, vec![check_button(p, t!("rune.buy.checkAgain"))]),
    })
}

/// Opens the window that connects a key or subscription of the person's own.
fn own_ai_button(p: &Pal) -> El {
    small_button(p, "session-buy-own".to_owned(), t!("rune.trial.own").to_owned(), false)
        .on_press(|s: &mut App, tx: &mut Tx| s.open_connect(None, false, tx))
}

/// The try without an account is over: the way to an account, then back to the task.
fn trial_card(s: &App, p: &Pal, dismiss: El) -> El {
    let (title, body, actions) = if trial::ready(s) {
        let resume = accent_button(p, "session-trial-resume", t!("rune.trial.resume").to_owned()).on_press(trial::resume);
        (t!("rune.trial.ready"), t!("rune.trial.ready.body"), vec![resume])
    } else {
        let sign_in = accent_button(p, "session-trial-sign-in", t!("rune.trial.signIn").to_owned()).on_press(crate::account::use_browser);
        let body = if crate::account::gives_credit(s) { t!("rune.trial.over.credit") } else { t!("rune.trial.over.body") };
        (t!("rune.trial.over"), body, vec![own_ai_button(p), sign_in])
    };
    card(p, title.to_owned(), (body.to_owned(), None, actions), dismiss)
}

/// "You're out of usage until …", its way on, and what pressing a button costs.
fn buy_card(s: &App, p: &Pal, reset_at: Option<i64>, content: (String, Option<String>, Vec<El>), dismiss: El) -> El {
    let title = match reset_at {
        Some(at) => {
            let (then, today) = (LocalTime::at(at), LocalTime::at(s.now_minute_ms()));
            let same_day = (then.year, then.month, then.day) == (today.year, today.month, today.day);
            t!("rune.buy.titleUntil", time = if same_day { short_time(then) } else { date_time(then) })
        }
        None => t!("rune.buy.title").to_owned(),
    };
    card(p, title, content, dismiss)
}

fn card(p: &Pal, title: String, content: (String, Option<String>, Vec<El>), dismiss: El) -> El {
    let (body, fine, actions) = content;
    col()
        .key("session-go-limit-tray")
        .role("status")
        .label(format!("{title}. {body}"))
        .w_full()
        .max_w(dock_w())
        .mb(-TUCK)
        .pl(14.0)
        .pr(8.0)
        .pt(8.0)
        .pb(TUCK + 10.0)
        .gap(2.0)
        .radius(12.0)
        .fill(p.bg_base)
        .box_shadow(Pal::ring_in(p.border))
        .child(
            row().w_full().gap(8.0).center_y()
                .child(icon(&GAUGE, 16.0).color(p.icon))
                .child(text(title).key("title").font(UI_MED.features("\"tnum\"")).color(p.text).wrap().grow(1.0).shrink().min_w(0.0))
                .child(dismiss),
        )
        .child(
            col().w_full().pl(24.0).pr(6.0).gap(8.0)
                .child(text(body).key("body").font(UI).color(p.muted).wrap().w_full())
                .child(row().key("session-go-limit-actions").w_full().flex_wrap().gap(6.0).center_y().justify_end().children(actions))
                .children(fine.map(|words| text(words).key("fine").font(UI.features("\"tnum\"")).color(p.faint).wrap().w_full())),
        )
}

/// Renders `SessionGoLimitTray` (`go-limit-tray.tsx:274-345`) when active for `session_id`.
pub(crate) fn tray(s: &App, p: &Pal, session_id: &str) -> Option<El> {
    let State::Shown(shown) = &s.kernel.slots.get(&GO_LIMIT).state else { return None };
    let server = match &*s.route {
        crate::Route::Session { server, id } if id == session_id => server,
        _ => crate::servers::runtime::active(s),
    };
    if !shown.matches_session(server, session_id) {
        return None;
    }
    let current = &shown.limit;
    let go_active = current.is_go_active();
    let has_free = !go_active && has_free_model(s);
    let reset = format_reset(current.reset_at, s.now_minute_ms());

    let link_btn = |key: String, label: String, url: String, contrast: bool| {
        small_button(p, key, label, contrast).on_press(move |_: &mut App, tx: &mut Tx| {
            crate::open_in::open_external(tx, &url);
        })
    };
    let mut action_els: Vec<El> = Vec::new();
    if go_active {
        action_els.push(
            small_button(p, "session-go-active-choose".to_owned(), t!("session.goActive.choose").to_owned(), true)
                .on_press(choose_go),
        );
    } else {
        match &current.next {
            Some(next) => {
                for (index, action) in next.actions.iter().enumerate() {
                    let label = action_label(action.kind, next.product);
                    action_els.push(link_btn(format!("session-go-next-{index}"), label, action.url.clone(), index == 0 && !has_free));
                }
            }
            None => {
                action_els.push(link_btn("session-go-limit-extra-usage".to_owned(), t!("session.goLimit.extraUsage").to_owned(), current.link.clone(), !has_free));
            }
        }
        if has_free {
            let label = t!("session.goLimit.switchFree").to_owned();
            action_els.push(
                small_button(p, "session-go-limit-free".to_owned(), label, true).on_press(switch_to_free),
            );
        }
    }
    let dismiss = row()
        .key("session-go-limit-dismiss")
        .role("button")
        .label_static(t!("common.dismiss"))
        .size(24.0, 24.0)
        .center()
        .radius(4.0)
        .hover(p.hover)
        .press(p.pressed)
        .focus_inset(p)
        .on_press(|s: &mut App, tx: &mut Tx| {
            dispatch(s, Event::Dismiss);
            tx.instant();
        })
        .child(icon(&ic::CLOSE, 14.0).color(p.icon_muted));
    if current.is_trial() {
        return Some(trial_card(s, p, dismiss));
    }
    if let Some(content) = buying(p, &s.kernel.slots.get(&GO_LIMIT).buy, current.waits) {
        return Some(buy_card(s, p, current.reset_at, content, dismiss));
    }
    action_els.push(dismiss);

    let mut actions = row().key("session-go-limit-actions").center_y().gap(4.0).children(action_els);
    if current.next.is_some() {
        actions = actions.flex_wrap().justify_end();
    }

    let frame = row()
        .key("session-go-limit-tray")
        .role("status")
        .w_full()
        .max_w(dock_w())
        .mb(-TUCK)
        .pl(12.0)
        .pr(6.0)
        .pt(6.0)
        .pb(TUCK + 6.0)
        .radius(10.0)
        .fill(p.bg_base)
        .box_shadow(Pal::ring_in(p.border))
        .center_y();

    let el = match &current.next {
        Some(next) => {
            let (title, body) = next_title_and_body(next);
            let mut detail_parts = Vec::with_capacity(2);
            if let Some(reset) = reset {
                detail_parts.push(reset);
            }
            if let Some(body) = body {
                detail_parts.push(body);
            }
            let detail = (!detail_parts.is_empty()).then(|| detail_parts.join(" "));
            let message = col()
                .key("session-go-limit-message")
                .grow(1.0)
                .shrink()
                .min_w(WRAP_MIN_W.min((hittab_ui::style::content_w() - 18.0).max(0.0)))
                .child(text(title.clone()).key("title").font(UI_MED.features("\"tnum\"")).color(p.text).wrap().w_full())
                .children(detail.as_ref().map(|d| {
                    text(d.clone()).key("body").font(UI.features("\"tnum\"")).color(p.muted).wrap().w_full()
                }));
            let a11y = match detail {
                Some(d) => format!("{title} {d}"),
                None => title,
            };
            frame
                .label(a11y)
                .flex_wrap()
                .gaps(4.0, 10.0)
                .justify_end()
                .child(message)
                .child(actions)
        }
        None => {
            let title = match current.name.as_deref().filter(|n| !n.is_empty()) {
                Some(name) => t!("session.goLimit.titleNamed", name = name),
                None => t!("session.goLimit.title").to_owned(),
            };
            let mut full = title.clone();
            for more in reset.into_iter().chain(current.waits.then(|| t!("rune.buy.waits").to_owned())) {
                full = format!("{full} {more}");
            }
            let message = text(full.clone())
                .key("session-go-limit-message")
                .font(UI.features("\"tnum\""))
                .color(p.muted)
                .spans(vec![Span::new(0, title.len()).weight(530.0).color(p.text)])
                .truncate_fade()
                .grow(1.0)
                .shrink()
                .min_w(0.0);
            frame.label(full).gap(10.0).child(message).child(actions)
        }
    };
    Some(el)
}
