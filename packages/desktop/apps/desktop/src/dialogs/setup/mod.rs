//! Setting HitTab up: one window with the three places its AI can come from (a HitTab account, the
//! person's own keys and subscriptions, or a model on this computer), and how far each one is. It
//! opens by itself once, on the first launch, and from the profile menu after that.

#[cfg(not(target_arch = "wasm32"))]
mod local;
mod view;

use hittab_kernel::Slot;
use rune::Tx;

use crate::App;

pub(crate) use view::view;

pub(crate) const OVERLAY_ID: &str = "dialog.setup";
/// Whether this profile was already shown the window.
#[cfg(not(target_arch = "wasm32"))]
const SHOWN: (&str, &str) = ("hittab.settings", "setupShown");

pub(crate) static SETUP: Slot<Setup> = Slot::new();

#[derive(Default)]
pub(crate) struct Setup {
    open: bool,
    /// The first launch was looked at: the window opened for it, or isn't wanted.
    settled: bool,
    pub local: Local,
}

/// How far the AI on this computer is.
#[derive(Clone, Debug, Default, PartialEq)]
pub(crate) enum Local {
    #[default]
    Unknown,
    /// Ollama has no model yet, or isn't here.
    Off,
    Installing,
    /// Ollama's own download page is open, and its installer is up to the person.
    ByHand,
    Starting,
    Downloading { done: u64, total: u64 },
    Ready { model: String },
    Failed(String),
}

impl Local {
    pub(crate) fn busy(&self) -> bool {
        matches!(self, Self::Installing | Self::ByHand | Self::Starting | Self::Downloading { .. })
    }
}

/// Hidden, not closed, while signing in or connecting shows: it comes back with what changed.
pub(crate) fn is_open(s: &App) -> bool {
    s.kernel.slots.get(&SETUP).open && !crate::account::is_open(s) && !hittab_feature_connect::ConnectHost::connect(s).is_modal_open()
}

pub(crate) fn open(s: &mut App, tx: &mut Tx) {
    tx.instant();
    let setup = s.kernel.slots.get_mut(&SETUP);
    setup.open = true;
    setup.settled = true;
    #[cfg(not(target_arch = "wasm32"))]
    if !setup.local.busy() {
        local::look(s);
    }
}

pub(crate) fn close(s: &mut App, tx: &mut Tx) {
    tx.instant();
    s.kernel.slots.get_mut(&SETUP).open = false;
    hittab_kernel::AppOverlays::on_overlay_closed(s, OVERLAY_ID);
}

/// The AI on this computer only serves chats that run on this computer.
fn runs_here(s: &App) -> bool {
    #[cfg(not(target_arch = "wasm32"))]
    {
        // Scenes have no server at all.
        !s.live() || crate::servers::runtime::is_local_sidecar(s.checkout.active_untracked())
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = s;
        false
    }
}

/// Opens the window on the very first launch, once the server is there and says who is signed in.
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn poll(s: &mut App, tx: &mut Tx) -> bool {
    if s.kernel.slots.untracked(&SETUP).settled
        || !crate::storage::is_ready()
        || !crate::launch::onboarding::eligible_for_splash(s)
        || !crate::account::listed(s)
    {
        return false;
    }
    s.kernel.slots.get_mut(&SETUP).settled = true;
    if crate::storage::json(SHOWN.0, SHOWN.1).is_some() {
        return false;
    }
    crate::storage::set_json(SHOWN.0, SHOWN.1, &serde_json::Value::Bool(true));
    if crate::account::email(s).is_some() || crate::account::is_open(s) {
        return false;
    }
    // Nobody has to choose anything before their first chat.
    if crate::account::own_ai(s).is_empty() {
        crate::account::start_trial(s, open);
        return false;
    }
    open(s, tx);
    true
}

#[cfg(target_arch = "wasm32")]
pub(crate) fn poll(_s: &mut App, _tx: &mut Tx) -> bool {
    false
}

/// Installs, starts and fills Ollama as far as each is still to do.
fn use_local(s: &mut App, model: &'static str, tx: &mut Tx) {
    tx.instant();
    #[cfg(not(target_arch = "wasm32"))]
    local::set_up(s, model);
    #[cfg(target_arch = "wasm32")]
    let _ = (s, model);
}

#[cfg(all(not(target_arch = "wasm32"), feature = "knobs"))]
mod scenes {
    use super::{Local, SETUP};
    use crate::App;

    fn at(s: &mut App, local: Local) {
        let setup = s.kernel.slots.get_mut(&SETUP);
        setup.open = true;
        setup.settled = true;
        setup.local = local;
    }

    rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
        ("setup", |s| at(s, Local::Off)),
        ("setup-downloading", |s| at(s, Local::Downloading { done: 1_400_000_000, total: 3_300_000_000 })),
        ("setup-ready", |s| at(s, Local::Ready { model: "qwen3.5:4b".to_owned() })),
        ("setup-failed", |s| at(s, Local::Failed("no space left on device".to_owned()))),
    ]);
}
