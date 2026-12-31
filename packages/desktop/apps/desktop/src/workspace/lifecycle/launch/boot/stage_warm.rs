//! `HitTab --stage-warm`: a short run of a build that is about to be installed, so that its first
//! real start is quick (`rune::handoff::stage_warm_macos_if_asked`).

/// Runs it when asked for, and ends the process.
///
/// An install at that very moment moves the app's folder away. Apple's graphics code then asks for
/// the main bundle, gets none and crashes, and the system tells the person that HitTab quit. Core
/// Foundation looks the bundle up once and keeps it, so that comes first here, and a run that has
/// none left just ends.
#[allow(unsafe_code)]
pub fn stage_warm_if_asked() {
    #[link(name = "CoreFoundation", kind = "framework")]
    unsafe extern "C" {
        fn CFBundleGetMainBundle() -> *const std::ffi::c_void;
    }
    if std::env::args().nth(1).as_deref() != Some("--stage-warm") { return; }
    // SAFETY: it takes nothing, and what it returns stays Core Foundation's own.
    if unsafe { CFBundleGetMainBundle() }.is_null() { std::process::exit(0); }
    let banner = format!("hittab-rune {} ({})", crate::updater::build_version(), crate::updater::build_channel());
    rune::handoff::stage_warm_macos_if_asked(Some(&banner));
}
