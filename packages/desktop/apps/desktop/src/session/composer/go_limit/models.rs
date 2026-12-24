//! The models the out-of-usage card can switch to: a free one, or the ones HitTab Go brings.

use hittab_kit::servers::ServerKey;
use rune::Tx;

use crate::jobs::Apply;
use crate::pickers::PickerHost as _;
use crate::servers::runtime::same_peer_key;
use crate::{App, Route};

use super::{Event, GO_LIMIT, State, dispatch};

fn is_listed_free_model(s: &App, m: &hittab_kit::model::Model) -> bool {
    let pk = &s.composer_ext.pickers;
    let cat = &*pk.catalog;
    let connected = cat.provider_order.is_empty() || cat.provider_order.iter().any(|p| p.as_str() == m.provider());
    m.free() && !m.is_speed() && pk.visible(m) && connected
}

pub(super) fn has_free_model(s: &App) -> bool {
    s.composer_ext.pickers.catalog.models.iter().any(|m| is_listed_free_model(s, m))
}

pub(super) fn free_model_key(s: &App) -> Option<String> {
    s.composer_ext
        .pickers
        .catalog
        .models
        .iter()
        .find(|m| is_listed_free_model(s, m))
        .map(|m| m.key.to_string())
}

fn go_model_keys(s: &App) -> Vec<String> {
    let cat = &*s.composer_ext.pickers.catalog;
    let connected = cat.provider_order.is_empty() || cat.provider_order.iter().any(|p| p.as_str() == "hittab-go");
    if !connected {
        return Vec::new();
    }
    cat.models
        .iter()
        .filter(|m| m.provider() == "hittab-go" && !m.is_speed())
        .map(|m| m.key.to_string())
        .collect()
}

fn finish_choose_go_synced(s: &mut App, tx: &mut Tx) {
    dispatch(s, Event::Dismiss);
    let keys = go_model_keys(s);
    // The refusal names the workspace that has Go. If this client is signed in to another one,
    // its catalog has no Go models to pick, so connecting the HitTab account fixes it.
    if keys.is_empty() {
        s.open_connect(Some("hittab"), false, tx);
        return;
    }
    crate::model_prefs::ensure_loaded(s);
    s.composer_ext.pickers.prefs.set_visibility(keys.iter().map(String::as_str), true);
    s.open_model_picker_for_provider("hittab-go", tx);
}

fn finish_choose_go(
    s: &mut App,
    seq: u64,
    server: &ServerKey,
    session_id: &str,
    dir: Option<&str>,
    read: crate::connect::ProviderModelsRead,
    tx: &mut Tx,
) {
    let same_server = same_peer_key(s.checkout.active_untracked(), server);
    let synced = same_server && crate::connect::apply_provider_models(s, dir, read, tx);
    let still_waiting = same_server && {
        let slot = s.kernel.slots.untracked(&GO_LIMIT);
        slot.choosing == Some(seq)
            && matches!(&slot.state, State::Shown(shown) if shown.matches_session(server, session_id) && shown.limit.is_go_active())
    };
    if s.kernel.slots.untracked(&GO_LIMIT).choosing == Some(seq) {
        s.kernel.slots.get_mut(&GO_LIMIT).choosing = None;
    }
    // A failed sync leaves the tray in place so the user can try again; it says nothing about the workspace.
    if !still_waiting || !synced {
        return;
    }
    if !matches!(&*s.route, Route::Session { server: rsrv, id } if id == session_id && same_peer_key(rsrv, server)) {
        return;
    }
    finish_choose_go_synced(s, tx);
}

/// Reloads `/api/provider` and `/api/model` before opening Go's models (the refusal can arrive
/// before the periodic Console config refresh brought Go in; `chooseGo` in `go-limit-tray.tsx`,
/// `hittab#69823`).
pub(super) fn choose_go(s: &mut App, tx: &mut Tx) {
    let (server, session_id) = match &s.kernel.slots.untracked(&GO_LIMIT).state {
        State::Shown(shown) if shown.limit.is_go_active() => (shown.server.clone(), shown.session_id.clone()),
        _ => return,
    };
    if !same_peer_key(&server, s.checkout.active_untracked())
        || !matches!(&*s.route, Route::Session { server: rsrv, id } if id == &session_id && same_peer_key(rsrv, &server))
    {
        return;
    }
    if !s.live() {
        finish_choose_go_synced(s, tx);
        return;
    }
    if s.kernel.slots.untracked(&GO_LIMIT).choosing.is_some() {
        return;
    }
    let seq = {
        let slot = s.kernel.slots.get_mut(&GO_LIMIT);
        slot.choose_seq = slot.choose_seq.wrapping_add(1);
        let seq = slot.choose_seq;
        slot.choosing = Some(seq);
        seq
    };
    let dir = crate::connect::ConnectHost::agent_directory(s);
    s.job_async(move |srv| async move {
        let read = crate::connect::fetch_provider_models(&srv, dir.as_deref()).await;
        Box::new(move |s: &mut App, tx: &mut Tx| {
            finish_choose_go(s, seq, &server, &session_id, dir.as_deref(), read, tx);
        }) as Apply
    });
}
