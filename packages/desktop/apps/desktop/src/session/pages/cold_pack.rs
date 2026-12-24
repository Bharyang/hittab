//! Desktop host facade for `hittab-feature-cold-pack` (`features/cold-pack`).
//!
//! All cooldown packing state machines, eligibility inspection, near-top pagination state, and
//! unpack hooks live in `hittab-feature-cold-pack` behind
//! [`hittab_feature_cold_pack::host::ColdPackHost`]; this facade and [`adapter`] keep
//! `NATIVE_PACK_GATE` slot ownership, `ParkedReadiness` mapping, `App` entrypoints, and every
//! `crate::session::pages::cold_pack::*` path in `apps/desktop`.

// `deny` instead of `forbid`: child module `split` expands `#[rune::split]` with
// `#[allow(unsafe_code)]` under `all(target_arch = "wasm32", rune_wasm_split)`.
#![deny(unsafe_code)]

mod adapter;
#[cfg(all(target_arch = "wasm32", rune_wasm_split))]
pub(crate) mod split;

/// Installs `hittab-feature-cold-pack`'s hook table synchronously on unsplit `wasm32` builds.
#[cfg(all(target_arch = "wasm32", not(rune_wasm_split)))]
#[inline]
pub(crate) fn install_eager() {
    hittab_feature_cold_pack::split::install_hooks();
}

#[cfg(not(target_arch = "wasm32"))]
pub(crate) use adapter::NATIVE_PACK_GATE;
pub(super) use adapter::parked_readiness;
pub(super) use hittab_feature_cold_pack::driver::Driver;
pub(crate) use hittab_feature_cold_pack::host::ParkedFingerprint;
#[cfg(feature = "perf-monitor")]
pub(crate) use hittab_feature_cold_pack::inspect::{
    ColdPackInspector, ColdPackTiming, IneligibleReason, TranscriptPackClass,
};
pub(super) use hittab_feature_cold_pack::near_top::NearTopState;
