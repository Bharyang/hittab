//! The small Update button in the profile's row, in sight while a newer HitTab is there: a press
//! restarts into the version already downloaded, or opens the download where the system's own
//! installer has to put it in place.

use super::*;
use hittab_i18n::t;

const LABEL: TextStyle = TextStyle::new(12.0, 560.0).lh(16.0);

/// Where a newer version stands.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Step {
    Ready,
    Download,
    Installing,
}

#[cfg(all(not(target_arch = "wasm32"), feature = "stories"))]
thread_local!(static SAMPLE: std::cell::Cell<Option<Step>> = const { std::cell::Cell::new(None) });

fn pending(s: &App) -> Option<(Step, String)> {
    #[cfg(all(not(target_arch = "wasm32"), feature = "stories"))]
    if let Some(step) = SAMPLE.get() {
        return Some((step, "2.0.0".into()));
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let state = hittab_feature_updater::state_view(s)?;
        let step = match state.phase {
            "ready" => Step::Ready,
            "download-required" => Step::Download,
            "installing" => Step::Installing,
            _ => return None,
        };
        Some((step, state.version.unwrap_or_default()))
    }
    #[cfg(target_arch = "wasm32")]
    {
        let _ = s;
        None
    }
}

/// Moves whenever the button would look different.
pub(super) fn stamp(s: &App) -> u64 {
    crate::updater::revision(s)
}

pub(super) fn view(s: &App, p: &Pal) -> Option<El> {
    let (step, version) = pending(s)?;
    let (label, help) = match step {
        Step::Ready => (t!("rune.update.ready"), t!("rune.update.readyHelp", version = version)),
        Step::Download => (t!("rune.update.download"), t!("rune.update.downloadHelp", version = version)),
        Step::Installing => (t!("rune.update.installing"), t!("rune.update.installingHelp", version = version)),
    };
    let button = row()
        .key("sidebar-update")
        .role("button")
        .label(label)
        .h(26.0)
        .px(10.0)
        .center()
        .radius(13.0)
        .focus_inset(p)
        .fill(p.bg_accent)
        .child(text(label).font(LABEL).color(Color::WHITE));
    let button = if step == Step::Installing {
        button.opacity(0.6)
    } else {
        button.hover(p.bg_accent.mix(Color::BLACK, 0.12)).on_press(press)
    };
    Some(button.help(help.to_string()).help_above())
}

fn press(s: &mut App, _: &mut Tx) {
    #[cfg(not(target_arch = "wasm32"))]
    crate::updater::run_menu(s);
    #[cfg(target_arch = "wasm32")]
    let _ = s;
}

#[cfg(all(not(target_arch = "wasm32"), feature = "stories"))]
mod scenes {
    use super::*;

    fn sample(s: &mut App, step: Step) {
        SAMPLE.set(Some(step));
        crate::scenes::open_scene(s);
        s.finish_stream();
    }

    rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
        ("update-ready", |s| sample(s, Step::Ready)),
        ("update-download", |s| sample(s, Step::Download)),
    ]);
}
