//! A project from a Git link: the server copies it into the HitTab folder, and it opens like any other project.
//! Opens from the app menu, the project menu and the palette.

use hittab_i18n::t;
use hittab_kernel::Slot;
use hittab_kit::client::Server;
use hittab_kit::servers::ServerKey;
use hittab_ui::widgets::{DialogKind, DialogSize, Fit, button, dialog_card, dialog_window, sized_modal};
use rune::{Cx, El, TextEdit, TextStyle, Tx, col, row, text};
use rune_kit::{ButtonVariant, TextInput};
use serde_json::json;
use std::time::Duration;

use crate::App;
use crate::jobs::Apply;
use crate::palette::{Pal, kit};

const TITLE: TextStyle = TextStyle::new(16.0, 600.0).lh(24.0);
const BODY: TextStyle = TextStyle::new(13.0, 440.0).lh(20.0);
/// A little over what the server gives Git, so its own answer arrives.
const PATIENCE: Duration = Duration::from_secs(21 * 60);

pub(crate) const OVERLAY_ID: &str = "dialog.clone_project";
pub(crate) static CLONE: Slot<Cloning> = Slot::new();

#[derive(Default)]
pub(crate) struct Cloning {
    state: State,
    link: TextEdit,
    /// The last copy asked for; an answer to an older one opens nothing.
    attempt: u64,
}

#[derive(Default)]
enum State {
    #[default]
    Closed,
    Ready,
    Copying,
    Refused(String),
}

pub(crate) fn is_open(s: &App) -> bool {
    !matches!(s.kernel.slots.get(&CLONE).state, State::Closed)
}

pub(crate) fn open(s: &mut App, tx: &mut Tx) {
    tx.instant();
    let clone = s.kernel.slots.get_mut(&CLONE);
    // Closed while it copies, it comes back to the same copy.
    if matches!(clone.state, State::Closed) {
        clone.state = State::Ready;
    }
    tx.focus("clone-link", false);
}

pub(crate) fn close(s: &mut App, tx: &mut Tx) {
    tx.instant();
    let attempt = s.kernel.slots.untracked(&CLONE).attempt + 1;
    *s.kernel.slots.get_mut(&CLONE) = Cloning { attempt, ..Cloning::default() };
    hittab_kernel::AppOverlays::on_overlay_closed(s, OVERLAY_ID);
}

fn copy(s: &mut App, tx: &mut Tx) {
    let clone = s.kernel.slots.get_mut(&CLONE);
    let remote = clone.link.text.trim().to_owned();
    if matches!(clone.state, State::Copying) || remote.is_empty() {
        return;
    }
    tx.instant();
    clone.state = State::Copying;
    clone.attempt += 1;
    let attempt = clone.attempt;
    let server: ServerKey = crate::servers::runtime::active(s).clone();
    s.job_async(move |srv: Server| async move {
        let answer = srv.call_within("POST", "/api/experimental/project/clone", Some(json!({ "remote": remote })), PATIENCE).await;
        Box::new(move |s: &mut App, tx: &mut Tx| {
            tx.instant();
            let current = s.kernel.slots.untracked(&CLONE).attempt == attempt;
            match answer.map(|v| v["directory"].as_str().unwrap_or_default().to_owned()) {
                Ok(directory) => {
                    if current {
                        close(s, tx);
                    }
                    // The copy finished even when nobody waited in front of it, so it still becomes a project.
                    crate::projects::home::add(s, &server, vec![directory.clone()], tx);
                    crate::status_toast::succeed(s, t!("rune.clone.done"), directory);
                }
                Err(why) if current => s.kernel.slots.get_mut(&CLONE).state = State::Refused(why),
                Err(why) => crate::status_toast::fail(s, t!("rune.clone.failed"), why),
            }
        }) as Apply
    });
}

fn press(p: &Pal, key: &'static str, label: &str, variant: ButtonVariant, busy: bool, on: fn(&mut App, &mut Tx)) -> El {
    button(label.to_owned(), variant).disabled(busy).on_press(on).build(&kit(p)).key(key)
}

pub(crate) fn view(s: &App, p: &Pal, cx: &Cx<App>) -> Vec<El> {
    let clone = s.kernel.slots.get(&CLONE);
    let busy = match &clone.state {
        State::Closed => return Vec::new(),
        State::Copying => true,
        State::Ready | State::Refused(_) => false,
    };
    let words = |body: &str| text(body.to_owned()).font(BODY).color(p.muted).wrap().w_full();
    let link = TextInput::new(&clone.link)
        .large()
        .width(None)
        .placeholder("https://github.com/owner/project")
        .label(t!("rune.clone.link"))
        .selection_style(p.field_selection)
        .disabled(busy)
        .on_edit(|s: &mut App| &mut s.kernel.slots.get_mut(&CLONE).link)
        .on_submit(copy)
        .build(&kit(p))
        .key("clone-link");
    let note = match &clone.state {
        State::Refused(why) => Some(text(why.clone()).key("clone-error").role("alert").font(BODY).color(p.danger).wrap().w_full()),
        State::Copying => Some(words(t!("rune.clone.copying")).key("clone-copying").role("status")),
        State::Closed | State::Ready => None,
    };
    let card = dialog_card(p, DialogKind::Form)
        .key("clone-card")
        .label(t!("rune.clone.title").to_owned())
        .clip_soft(0.0)
        .modal_tx(true, |s: &mut App, tx: &mut Tx| close(s, tx))
        .child(
            col().key("clone-body").w_full().min_w(0.0).padding(20.0).gap(12.0)
                .child(text(t!("rune.clone.title")).role("heading").level(2).font(TITLE).color(p.text).wrap().w_full())
                .child(words(t!("rune.clone.body")))
                .child(link)
                .children(note),
        )
        .child(
            row().key("clone-footer").w_full().px(20.0).pb(20.0).gap(8.0).flex_wrap().justify_end()
                .child(press(p, "clone-cancel", if busy { t!("common.close") } else { t!("common.cancel") }, ButtonVariant::GhostMuted, false, close))
                .child(press(p, "clone-start", t!("rune.clone.start"), ButtonVariant::Contrast, busy, copy)),
        );
    sized_modal("clone", p, DialogSize::Normal, Fit::Content, dialog_window(cx, s.effective_zoom()), card)
}

#[cfg(all(not(target_arch = "wasm32"), feature = "knobs"))]
rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
    ("clone-project", |s| s.kernel.slots.get_mut(&CLONE).state = State::Ready),
    ("clone-project-refused", |s| {
        let clone = s.kernel.slots.get_mut(&CLONE);
        clone.link = TextEdit::new("https://github.com/someone/private");
        clone.state = State::Refused("remote: Repository not found.".to_owned());
    }),
]);
