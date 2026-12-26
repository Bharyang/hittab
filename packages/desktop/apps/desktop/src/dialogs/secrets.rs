//! The open project's secrets: passwords and keys its commands can use while the AI and the chat only
//! ever see their names. The server keeps the values in the computer's own password store and never
//! sends one back. Opens with `/secret`, the chat's top-right menu and the palette.

use hittab_i18n::t;
use hittab_kernel::Slot;
use hittab_kit::client::Server;
use hittab_search::query::percent_encode;
use hittab_ui::widgets::{DialogKind, DialogSize, Fit, button, dialog_card, dialog_window, sized_modal};
use rune::{Cx, El, SecretInput, TextEdit, TextStyle, Tx, col, row, text};
use rune_kit::{ButtonVariant, TextInput};
use serde::Deserialize;
use serde_json::json;
use std::time::Duration;

use crate::App;
use crate::jobs::Apply;
use crate::palette::{Pal, kit};

const TITLE: TextStyle = TextStyle::new(16.0, 600.0).lh(24.0);
const LABEL: TextStyle = TextStyle::new(13.0, 530.0).lh(20.0);
const BODY: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0);
const TALLEST: f32 = 180.0;
/// The computer may ask the person to unlock its password store.
const PATIENCE: Duration = Duration::from_secs(90);

pub(crate) const OVERLAY_ID: &str = "dialog.secrets";
pub(crate) static SECRETS: Slot<Secrets> = Slot::new();

/// A key.
pub(crate) static ICON: rune::Icon = rune::Icon {
    name: "secret-16",
    view: 16.0,
    body: r#"<circle cx="5" cy="11" r="2.5" stroke="currentColor"/><path d="M7 9L13 3M10.5 5.5L12.5 7.5" stroke-linecap="round" stroke-linejoin="round" stroke="currentColor"/>"#,
};

#[derive(Default)]
pub(crate) struct Secrets {
    state: State,
    name: TextEdit,
    value: SecretInput,
    /// The project it was opened for, whatever is shown behind it later.
    directory: String,
    /// The last thing asked of the server; an answer to anything older is ignored.
    attempt: u64,
}

#[derive(Default)]
enum State {
    #[default]
    Closed,
    Reading,
    Ready { found: List, step: Step },
    /// The names couldn't be read.
    Failed { why: String },
}

enum Step {
    Idle,
    /// The person is asked whether to delete this one.
    Asking(String),
    Sending,
    Refused(String),
}

#[derive(Clone, Debug, Default, Deserialize)]
struct List {
    names: Vec<String>,
    kept: String,
}

pub(crate) fn is_open(s: &App) -> bool {
    !matches!(s.kernel.slots.get(&SECRETS).state, State::Closed)
}

pub(crate) fn open(s: &mut App, tx: &mut Tx) {
    let Some(directory) = crate::connect::ConnectHost::agent_directory_ref(s).map(|d| d.into_owned()) else { return };
    s.kernel.slots.get_mut(&SECRETS).directory = directory;
    read(s, tx);
}

pub(crate) fn close(s: &mut App, tx: &mut Tx) {
    tx.instant();
    let attempt = s.kernel.slots.untracked(&SECRETS).attempt + 1;
    // Nothing typed stays behind.
    *s.kernel.slots.get_mut(&SECRETS) = Secrets { attempt, ..Secrets::default() };
    hittab_kernel::AppOverlays::on_overlay_closed(s, OVERLAY_ID);
}

fn at(path: &str, directory: &str) -> String {
    format!("/api/experimental/secret{path}?location%5Bdirectory%5D={}", percent_encode(directory))
}

/// Makes a change when there is one, then reads the names again.
fn ask(s: &mut App, change: Option<(&'static str, String, Option<serde_json::Value>)>) {
    let secrets = s.kernel.slots.get_mut(&SECRETS);
    secrets.attempt += 1;
    let (attempt, directory) = (secrets.attempt, secrets.directory.clone());
    s.job_async(move |srv: Server| async move {
        let answer = async {
            if let Some((method, name, body)) = change {
                srv.call_within(method, &at(&format!("/{name}"), &directory), body, PATIENCE).await?;
            }
            let answer = srv.call_within("GET", &at("", &directory), None, PATIENCE).await?;
            List::deserialize(&answer["data"]).map_err(|e| e.to_string())
        }
        .await;
        Box::new(move |s: &mut App, tx: &mut Tx| {
            let secrets = s.kernel.slots.get_mut(&SECRETS);
            if secrets.attempt != attempt {
                return;
            }
            tx.instant();
            let why = match answer {
                Ok(found) => {
                    secrets.name = TextEdit::default();
                    secrets.value = SecretInput::default();
                    secrets.state = State::Ready { found, step: Step::Idle };
                    return;
                }
                Err(why) => why,
            };
            match &mut secrets.state {
                State::Ready { step, .. } => *step = Step::Refused(why),
                state => *state = State::Failed { why },
            }
        }) as Apply
    });
}

fn read(s: &mut App, tx: &mut Tx) {
    tx.instant();
    s.kernel.slots.get_mut(&SECRETS).state = State::Reading;
    ask(s, None);
}

fn turn(s: &mut App, next: Step, tx: &mut Tx) {
    tx.instant();
    if let State::Ready { step, .. } = &mut s.kernel.slots.get_mut(&SECRETS).state {
        *step = next;
    }
}

fn save(s: &mut App, tx: &mut Tx) {
    let secrets = s.kernel.slots.untracked(&SECRETS);
    if !matches!(&secrets.state, State::Ready { step, .. } if !matches!(step, Step::Sending)) {
        return;
    }
    let (name, value) = (secrets.name.text.trim().to_owned(), secrets.value.expose_secret(str::to_owned));
    let fits = name.len() <= 64
        && name.starts_with(|c: char| c.is_ascii_alphabetic() || c == '_')
        && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_');
    if !fits {
        turn(s, Step::Refused(t!("rune.secrets.name.wrong").to_owned()), tx);
        return tx.focus("secrets-name", false);
    }
    if value.trim().is_empty() {
        turn(s, Step::Refused(t!("rune.secrets.value.none").to_owned()), tx);
        return tx.focus("secrets-value", false);
    }
    turn(s, Step::Sending, tx);
    ask(s, Some(("PUT", name, Some(json!({ "value": value })))));
}

fn remove(s: &mut App, name: String, tx: &mut Tx) {
    turn(s, Step::Sending, tx);
    ask(s, Some(("DELETE", name, None)));
}

fn press(p: &Pal, key: impl Into<String>, label: &str, variant: ButtonVariant, busy: bool, on: impl Fn(&mut App, &mut Tx) + 'static) -> El {
    button(label.to_owned(), variant).disabled(busy).on_press(on).build(&kit(p)).key(key.into())
}

fn words(p: &Pal, body: impl Into<String>) -> El {
    text(body.into()).font(BODY).color(p.muted).wrap().w_full()
}

fn alert(p: &Pal, why: &str) -> El {
    text(why.to_owned()).key("secrets-error").role("alert").font(BODY).color(p.danger).wrap().w_full()
}

fn labelled(p: &Pal, label: &str, field: El) -> El {
    col().w_full().min_w(0.0).gap(4.0).child(text(label.to_owned()).font(LABEL).color(p.text)).child(field)
}

fn line(p: &Pal, name: &str, busy: bool) -> El {
    let owned = name.to_owned();
    row()
        .key(format!("secrets-{name}"))
        .w_full()
        .min_w(0.0)
        .gap(12.0)
        .center_y()
        .child(text(name.to_owned()).font(LABEL).color(p.text).truncate().grow(1.0).shrink().min_w(0.0))
        .child(press(p, format!("secrets-remove-{name}"), t!("common.delete"), ButtonVariant::GhostMuted, busy, move |s, tx| turn(s, Step::Asking(owned.clone()), tx)))
}

fn ready(p: &Pal, secrets: &Secrets, found: &List, step: &Step) -> (Vec<El>, Vec<El>) {
    if let Step::Asking(name) = step {
        let owned = name.clone();
        return (
            vec![text(t!("rune.secrets.remove.ask", name = name)).key("secrets-ask").role("alert").font(LABEL).color(p.text).wrap().w_full()],
            vec![
                press(p, "secrets-remove-no", t!("common.cancel"), ButtonVariant::GhostMuted, false, |s, tx| turn(s, Step::Idle, tx)),
                press(p, "secrets-remove-yes", t!("common.delete"), ButtonVariant::Contrast, false, move |s, tx| remove(s, owned.clone(), tx)),
            ],
        );
    }
    let busy = matches!(step, Step::Sending);
    let k = &kit(p);
    let name = TextInput::new(&secrets.name)
        .large()
        .width(None)
        .placeholder("API_KEY")
        .label(t!("rune.secrets.name"))
        .selection_style(p.field_selection)
        .disabled(busy)
        .on_edit(|s: &mut App| &mut s.kernel.slots.get_mut(&SECRETS).name)
        .on_submit(save)
        .build(k)
        .key("secrets-name");
    let value = crate::servers::dialog::secret_field(
        k,
        p.field_selection,
        &secrets.value,
        t!("rune.secrets.value"),
        "",
        busy,
        "secrets-value",
        |s| &mut s.kernel.slots.get_mut(&SECRETS).value,
        |_, _| {},
        save,
    );
    let mut body = vec![words(p, t!("rune.secrets.body"))];
    if !found.names.is_empty() {
        body.push(col().key("secrets-list").w_full().min_w(0.0).gap(4.0).max_h(TALLEST).scroll(rune::ScrollSpec::default()).children(found.names.iter().map(|name| line(p, name, busy))));
    }
    body.push(labelled(p, t!("rune.secrets.name"), name));
    body.push(labelled(p, t!("rune.secrets.value"), value));
    if found.kept == "memory" {
        body.push(words(p, t!("rune.secrets.memory")));
    }
    if let Step::Refused(why) = step {
        body.push(alert(p, why));
    }
    (body, vec![press(p, "secrets-save", t!("common.save"), ButtonVariant::Contrast, busy, save)])
}

pub(crate) fn view(s: &App, p: &Pal, cx: &Cx<App>) -> Vec<El> {
    let secrets = s.kernel.slots.get(&SECRETS);
    let (body, ways) = match &secrets.state {
        State::Closed => return Vec::new(),
        State::Reading => (vec![words(p, t!("common.loading"))], Vec::new()),
        State::Failed { why } => (vec![alert(p, why)], vec![press(p, "secrets-retry", t!("rune.pulls.retry"), ButtonVariant::Contrast, false, read)]),
        State::Ready { found, step } => ready(p, secrets, found, step),
    };
    let card = dialog_card(p, DialogKind::Form)
        .key("secrets-card")
        .label(t!("rune.secrets.title").to_owned())
        .clip_soft(0.0)
        .modal_tx(true, |s: &mut App, tx: &mut Tx| close(s, tx))
        .child(
            col().key("secrets-body").w_full().min_w(0.0).padding(20.0).gap(12.0)
                .child(text(t!("rune.secrets.title")).role("heading").level(2).font(TITLE).color(p.text).wrap().w_full())
                .children(body),
        )
        .child(
            row().key("secrets-footer").w_full().px(20.0).pb(20.0).gap(8.0).flex_wrap().justify_end()
                .child(press(p, "secrets-close", t!("common.close"), ButtonVariant::GhostMuted, false, close))
                .children(ways),
        );
    sized_modal("secrets", p, DialogSize::Normal, Fit::Content, dialog_window(cx, s.effective_zoom()), card)
}

#[cfg(all(not(target_arch = "wasm32"), feature = "knobs"))]
mod scenes {
    use super::{List, SECRETS, State, Step};
    use crate::App;

    fn at(s: &mut App, names: &[&str], step: Step) {
        let found = List { names: names.iter().map(|name| (*name).to_owned()).collect(), kept: "vault".to_owned() };
        s.kernel.slots.get_mut(&SECRETS).state = State::Ready { found, step };
    }

    rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
        ("secrets-new", |s| at(s, &[], Step::Idle)),
        ("secrets", |s| at(s, &["DATABASE_PASSWORD", "STRIPE_TEST_KEY"], Step::Idle)),
        ("secrets-remove", |s| at(s, &["STRIPE_TEST_KEY"], Step::Asking("STRIPE_TEST_KEY".to_owned()))),
    ]);
}
