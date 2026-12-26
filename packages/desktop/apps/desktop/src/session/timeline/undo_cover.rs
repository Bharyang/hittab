//! What undo can't bring back (`/api/experimental/snapshot/status`): said when a folder without undo
//! is opened, in the approvals menu, and after a revert, so nobody counts on files coming back that
//! can't.

use std::collections::HashMap;
use std::time::Duration;

use hittab_i18n::t;
use hittab_kernel::Slot;
use hittab_kit::integration::location_query;
use hittab_ui::popup::Item;
use rune::Tx;
use serde_json::Value;

use crate::App;
use crate::approvals::{Place, place};
use crate::jobs::Apply;

const PATH: &str = "/api/experimental/snapshot/status";
/// File names a message spells out before it counts the rest.
const NAMED: usize = 2;

/// Why a folder has no undo.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Off {
    TooManyFiles,
    WholeDrive,
    Settings,
    Other,
}

impl Off {
    fn about(self) -> &'static str {
        match self {
            Self::TooManyFiles => t!("rune.undo.off.large"),
            Self::WholeDrive => t!("rune.undo.off.broad"),
            Self::Settings => t!("rune.undo.off.disabled"),
            Self::Other => t!("rune.undo.off.other"),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
enum Cover {
    Asked,
    /// Undo works, but for these files, which are too large to be copied.
    On { left: Vec<String> },
    Off(Off),
    /// The server is too old, or couldn't be asked.
    Unknown,
}

#[derive(Default)]
pub struct Covers(HashMap<Place, Cover>);

pub(crate) static UNDO_COVER: Slot<Covers> = Slot::new();

/// What an answer is for.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Asking {
    Opened,
    Reverted,
}

fn read(answer: &Value) -> Cover {
    let data = &answer["data"];
    match data["active"].as_bool() {
        Some(true) => {
            let left = data["left"].as_array().into_iter().flatten().filter_map(Value::as_str).map(str::to_owned);
            Cover::On { left: left.collect() }
        }
        Some(false) => Cover::Off(match data["reason"].as_str() {
            Some("large") => Off::TooManyFiles,
            Some("broad") => Off::WholeDrive,
            Some("disabled") => Off::Settings,
            _ => Off::Other,
        }),
        None => Cover::Unknown,
    }
}

/// `next`, and the files known to be left out before: one of them may be gone since, which is when
/// it matters most.
fn merged(before: Option<&Cover>, next: Cover) -> Cover {
    match (before, next) {
        (Some(Cover::On { left: old }), Cover::On { mut left }) => {
            left.extend(old.iter().filter(|x| !left.contains(x)).cloned().collect::<Vec<_>>());
            Cover::On { left }
        }
        (Some(old), Cover::Unknown) if *old != Cover::Asked => old.clone(),
        (_, next) => next,
    }
}

fn names(left: &[String]) -> String {
    let named = left.iter().take(NAMED).map(String::as_str).collect::<Vec<_>>().join(", ");
    match left.len().saturating_sub(NAMED) {
        0 => named,
        more => t!("rune.undo.left.more", names = named, count = more),
    }
}

fn ask(s: &mut App, at: Place, asking: Asking) {
    s.job_after_async(Duration::ZERO, move |srv| async move {
        let answer = srv.call("GET", &format!("{PATH}{}", location_query(Some(&at.1))), None).await;
        Box::new(move |s: &mut App, tx: &mut Tx| {
            tx.instant();
            let next = answer.map_or(Cover::Unknown, |x| read(&x));
            let next = merged(s.kernel.slots.get(&UNDO_COVER).0.get(&at), next);
            tell(s, &next, asking);
            s.kernel.slots.get_mut(&UNDO_COVER).0.insert(at, next);
        }) as Apply
    });
}

fn tell(s: &mut App, cover: &Cover, asking: Asking) {
    match (cover, asking) {
        // Their own choice in Settings needs no reminder until it matters.
        (Cover::Off(Off::Settings), Asking::Opened) => {}
        (Cover::Off(why), Asking::Opened) => crate::status_toast::say(s, t!("rune.undo.off.title"), why.about()),
        (Cover::Off(why), Asking::Reverted) => crate::status_toast::say(s, t!("rune.undo.kept.title"), why.about()),
        (Cover::On { left }, Asking::Reverted) if !left.is_empty() => {
            let about = t!("rune.undo.left.about", names = names(left));
            crate::status_toast::say(s, t!("rune.undo.left.title"), about);
        }
        (Cover::On { .. } | Cover::Asked | Cover::Unknown, _) => {}
    }
}

/// Asks about the open folder the first time it is shown.
pub(crate) fn poll(s: &mut App) {
    if !s.live() || !crate::account::listed(s) {
        return;
    }
    let at = place(s);
    if at.1.is_empty() || s.kernel.slots.try_untracked(&UNDO_COVER).is_some_and(|x| x.0.contains_key(&at)) {
        return;
    }
    s.kernel.slots.get_mut(&UNDO_COVER).0.insert(at.clone(), Cover::Asked);
    ask(s, at, Asking::Opened);
}

/// A chat went back: says what of its files couldn't.
pub(crate) fn reverted(s: &mut App, session: &str) {
    let Some(dir) = s.session_untracked(session).map(|x| x.directory.clone()) else { return };
    if s.live() {
        ask(s, (crate::servers::runtime::active(s).clone(), dir), Asking::Reverted);
    }
}

/// The approvals menu's row about undo, where there is something to know before giving access.
pub(crate) fn row(s: &App) -> Option<Item> {
    let (title, note) = match s.kernel.slots.get(&UNDO_COVER).0.get(&place(s))? {
        Cover::Off(_) => (t!("rune.undo.off.title"), t!("rune.undo.off.note").to_owned()),
        Cover::On { left } if !left.is_empty() => (t!("rune.undo.left.title"), names(left)),
        Cover::On { .. } | Cover::Asked | Cover::Unknown => return None,
    };
    Some(Item::new("undo", title).note(note).enabled(false))
}

#[cfg(not(target_arch = "wasm32"))]
rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
    ("undo-off", |s| {
        crate::scenes::open_scene(s);
        s.finish_stream();
        let at = place(s);
        let cover = Cover::Off(Off::TooManyFiles);
        tell(s, &cover, Asking::Opened);
        s.kernel.slots.get_mut(&UNDO_COVER).0.insert(at, cover);
        crate::approvals::open_scene(s);
    }),
    ("undo-left", |s| {
        crate::scenes::open_scene(s);
        s.finish_stream();
        let at = place(s);
        let left = ["film.mp4", "assets/backup.zip", "raw/photo.psd"].map(str::to_owned).to_vec();
        let cover = Cover::On { left };
        tell(s, &cover, Asking::Reverted);
        s.kernel.slots.get_mut(&UNDO_COVER).0.insert(at, cover);
        crate::approvals::open_scene(s);
    }),
]);
