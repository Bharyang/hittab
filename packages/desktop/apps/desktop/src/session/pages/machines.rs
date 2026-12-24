//! Thin adapter binding `hittab_runtime::machines::pages` to the desktop [`crate::Route`].

pub use hittab_runtime::machines::pages::{
    Bridge, BridgeEffect, BridgeEvent, HOLD, Histories, History, HistoryEffect, HistoryEvent, Key, LATEST, OpenEvent, Stall,
};

pub type Opening = hittab_runtime::machines::pages::Opening<crate::Route>;
