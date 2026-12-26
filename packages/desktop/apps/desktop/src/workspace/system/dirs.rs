//! Where this app keeps its files, resolved once from the environment through `rune::dirs`.
//!
//! | What | macOS | Windows |
//! | --- | --- | --- |
//! | The app's database (`hittab.sqlite`: settings, windows, tabs, drafts, prompt history) | `~/Library/Application Support/rune-hittab` | `%APPDATA%\rune-hittab` |
//! | Caches (Office fonts, updates) | `~/Library/Caches/rune-hittab` | `%LOCALAPPDATA%\rune-hittab\Cache` |
//! | Motion log, historical `perf/` logs | `~/Library/Logs/hittab-rune` (`hittab-rune.stable`, `.beta`, `.pr-<N>`, `.debug` on those channels) | `%LOCALAPPDATA%\rune-hittab\Logs` |
//! | Update downloads and records | `~/Library/Caches/<team bundle id>/Updates` | `%LOCALAPPDATA%\rune-hittab\Cache\Updates` |
//! | Browser engine: installed versions, browser profiles (shared with every app with a browser pane) | `~/Library/Application Support/com.hittab.app` (versions on macOS: `com.hittab.engines`) | `%LOCALAPPDATA%\com.hittab.app` |
//!
//! Linux follows XDG. The folder names differ from HitTab Desktop's (`com.hittab.desktop*`),
//! so the two apps never share files. `RUNE_DIRS_ROOT=<root>` moves every folder this app writes
//! under `<root>` for an isolated run.
//!
//! A debug build keeps its own folders, `rune-hittab.debug` in place of `rune-hittab`, unless
//! `RUNE_DIRS_ROOT` places them: a development or harness run never reads or writes the profile a
//! release build keeps, as HitTab Desktop's unpackaged runs keep `com.hittab.desktop.dev`
//! apart from the release's (`packages/desktop/src/main/constants.ts`, `APP_ID`). A pull
//! request's build (`com.hittab.rune.pr.<N>`) keeps `rune-hittab.pr-<N>`, as each of
//! HitTab Desktop's channels has its own `userData`: installing, running or uninstalling one
//! never touches another's profile (a `RUNE_DIRS_ROOT` run, apart already, keeps `rune-hittab`
//! under its root). Stable and beta builds keep `rune-hittab.stable` and `rune-hittab.beta`
//! (apps of their own beside dev's, as HitTab Desktop's Dev, Beta and production apps are);
//! dev keeps `rune-hittab`. The browser engine's folder stays shared.

use std::path::PathBuf;
#[cfg(not(target_arch = "wasm32"))]
use std::sync::OnceLock;

#[cfg(not(target_arch = "wasm32"))]
use rune::dirs::AppDirs;

use crate::App;

#[cfg(not(target_arch = "wasm32"))]
const APP_ID: &str = "rune-hittab";
#[cfg(not(target_arch = "wasm32"))]
const DEBUG_APP_ID: &str = "rune-hittab.debug";

/// The app's folders, for code that removes them (`install`).
#[cfg(not(target_arch = "wasm32"))]
pub(crate) fn app() -> Option<&'static AppDirs> {
    static DIRS: OnceLock<Option<AppDirs>> = OnceLock::new();
    DIRS.get_or_init(|| {
        let dirs = AppDirs::new(APP_ID)?;
        // A `RUNE_DIRS_ROOT` run is apart already, and the harness seeds `rune-hittab` there.
        if dirs.is_rooted() {
            return Some(dirs);
        }
        AppDirs::new(if cfg!(debug_assertions) { DEBUG_APP_ID } else { release_id() })
    })
    .as_ref()
}

/// A release build's folders' name: `rune-hittab`, or a pull request's build's own
/// `rune-hittab.pr-<N>` (its bundle id, `com.hittab.rune.pr.<N>`, is set at build time).
#[cfg(not(target_arch = "wasm32"))]
fn release_id() -> &'static str {
    static ID: OnceLock<String> = OnceLock::new();
    ID.get_or_init(pr_id)
}

#[cfg(not(target_arch = "wasm32"))]
fn pr_id() -> String {
    let pr = option_env!("HITTAB_RUNE_BUNDLE_ID").and_then(|id| {
        id.strip_prefix("com.hittab.desktop.pr.")
            .or_else(|| id.strip_prefix("com.hittab.rune.pr."))
    });
    match pr {
        Some(n) if !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()) => format!("{APP_ID}.pr-{n}"),
        // Stable and beta are apps of their own beside dev's (`win_install::side_by_side`), each
        // with its own `userData` as HitTab Desktop's channels have; dev keeps `rune-hittab`.
        _ => match option_env!("HITTAB_RUNE_BUILD_CHANNEL") {
            Some(c @ ("stable" | "beta")) => format!("{APP_ID}.{c}"),
            _ => APP_ID.to_owned(),
        },
    }
}

/// Whether `RUNE_DIRS_ROOT` put every folder this app writes under one scratch root.
#[cfg(not(target_arch = "wasm32"))]
pub fn rooted() -> bool {
    app().is_some_and(AppDirs::is_rooted)
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn rooted() -> bool { false }

/// The app's database (`hittab.sqlite`) and the files it imported from, retired beside it.
#[cfg(not(target_arch = "wasm32"))]
pub fn data() -> Option<PathBuf> {
    Some(app()?.data().to_owned())
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn data() -> Option<PathBuf> { None }

/// User configuration: `plugins-override/` (the same folder as `data` on macOS and Windows).
#[cfg(not(target_arch = "wasm32"))]
pub fn config() -> Option<PathBuf> {
    Some(app()?.config().to_owned())
}

/// Rebuildable caches; safe to delete.
#[cfg(not(target_arch = "wasm32"))]
pub fn cache() -> Option<PathBuf> {
    Some(app()?.cache().to_owned())
}
#[cfg(all(target_arch = "wasm32", feature = "office"))]
#[inline]
pub fn cache() -> Option<PathBuf> { None }

/// The log folder: the motion log (and any historical `perf/` logs), what Export logs packs.
/// macOS keeps the folder it always had on dev (and under `RUNE_DIRS_ROOT`); each other channel's
/// app id (`stable`, `beta`, `pr-<N>`, `debug`) names its own beside it, so two running channels
/// never share one `motion.jsonl`.
#[cfg(not(target_arch = "wasm32"))]
pub fn logs() -> Option<PathBuf> {
    let app = app()?;
    #[cfg(target_os = "macos")]
    let logs = app.sibling(&format!("hittab-rune{}", app.id().strip_prefix(APP_ID).unwrap_or_default())).logs().to_owned();
    #[cfg(not(target_os = "macos"))]
    let logs = app.logs().to_owned();
    Some(logs)
}

/// The motion log (`motion.jsonl`).
#[cfg(not(target_arch = "wasm32"))]
pub fn motion_log() -> Option<PathBuf> {
    Some(logs()?.join("motion.jsonl"))
}

/// Where the updater downloads a release and keeps its records: the team bundle's caches on
/// macOS (`com.hittab.desktop` on stable, `com.hittab.desktop.dev` on dev, beta its own), the
/// app's cache folder elsewhere.
#[cfg(not(target_arch = "wasm32"))]
pub fn updates() -> Option<PathBuf> {
    let app = app()?;
    #[cfg(target_os = "macos")]
    let cache = {
        let bundle = match option_env!("HITTAB_RUNE_BUILD_CHANNEL") {
            Some("beta") => "com.hittab.rune.beta",
            _ => hittab_feature_updater::mac::TEAM_BUNDLE_ID,
        };
        app.sibling(bundle).cache().join("Updates")
    };
    #[cfg(not(target_os = "macos"))]
    let cache = app.cache().join("Updates");
    Some(cache)
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn updates() -> Option<PathBuf> { None }

/// HitTab Desktop's Electron `userData` folders in deterministic channel priority order
/// (`packages/desktop/src/main/identity.ts:12-31`):
/// - `stable` release: strictly production (`com.hittab.desktop`) — never cross-imports beta/dev.
/// - `beta` release: strictly Beta (`com.hittab.desktop.beta`).
/// - `dev` / PR / debug / `RUNE_DIRS_ROOT`: Dev first (`com.hittab.desktop.dev`), falling back
///   to production (`com.hittab.desktop`) only when Dev is confirmed absent (also matches
///   `perf/launch.bench.ts`, which places its fixture under `config/com.hittab.desktop`).
#[cfg(not(target_arch = "wasm32"))]
pub fn official() -> Vec<PathBuf> {
    let Some(app) = app() else { return Vec::new() };
    let names: &[&str] = if app.is_rooted() || cfg!(debug_assertions) {
        &["com.hittab.desktop.dev", "com.hittab.desktop"]
    } else {
        match option_env!("HITTAB_RUNE_BUILD_CHANNEL") {
            Some("stable") => &["com.hittab.desktop"],
            Some("beta") => &["com.hittab.desktop.beta"],
            _ => &["com.hittab.desktop.dev", "com.hittab.desktop"],
        }
    };
    names.iter().map(|n| app.sibling(n).config().to_owned()).collect()
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn official() -> Vec<PathBuf> { Vec::new() }

/// The browser and office engines' folders (installed versions, profiles, sockets), shared
/// with every Rune app: beside this app's, so `RUNE_DIRS_ROOT` moves them too.
#[cfg(not(target_arch = "wasm32"))]
pub fn engine() -> Option<AppDirs> {
    Some(app()?.sibling("com.hittab.app"))
}

/// The folder the Hex dictation app writes its endpoint file to.
#[cfg(not(target_arch = "wasm32"))]
pub fn hex_support() -> Option<PathBuf> {
    Some(app()?.sibling("hex").data().to_owned())
}

/// Where Export saves a session or debug logs.
/// On Windows, honors the user's Downloads known folder (including OneDrive or custom drive
/// redirection) unless `RUNE_DIRS_ROOT` roots all folders under a scratch directory.
#[cfg(not(target_arch = "wasm32"))]
pub fn downloads() -> Option<PathBuf> {
    let app = app()?;
    #[cfg(target_os = "windows")]
    if !app.is_rooted()
        && let Some(dir) = win_install::downloads()
    {
        return Some(dir);
    }
    Some(app.downloads()?.to_owned())
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn downloads() -> Option<PathBuf> { None }

/// The user's home folder as text (`USERPROFILE` on Windows), or empty when there is none.
#[cfg(not(target_arch = "wasm32"))]
pub fn home() -> String {
    app().and_then(AppDirs::home).map(|h| h.to_string_lossy().into_owned()).unwrap_or_default()
}
#[cfg(target_arch = "wasm32")]
#[inline]
pub fn home() -> String { String::new() }

impl App {
    /// `dir` on `server` with that server's home folder shown as `~`: this machine's (the
    /// fixture's, in a fixture run) for the app's own server, another's as it reported it
    /// (`servers::health::home`), else the folder as it is (`previewPath`, `tab-nav.tsx:146-155`).
    pub(crate) fn tilde(&self, server: &hittab_kit::servers::ServerKey, dir: &str) -> String {
        if crate::servers::runtime::is_local_sidecar(server) {
            return hittab_kit::path::tilde(dir, &self.home);
        }
        crate::servers::health::home(server).map_or_else(|| dir.to_owned(), |home| hittab_kit::path::tilde(dir, &home))
    }
}
