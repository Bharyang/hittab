//! Desktop host adapter for `hittab-feature-egg` (`features/egg`).
//!
//! On `wasm32`, the 3D `wgpu` pin board, Brick Breaker game, and Web Audio synth are omitted to
//! keep `app_bg.wasm` lean; only the static new-session wordmark and a zero-sized `EGG` slot
//! remain so `view::draft` and `view::mod` work identically without `hittab-feature-egg`.

use hittab_kernel::Slot;

pub(crate) static EGG: Slot<Egg> = Slot::new();

#[cfg(not(target_arch = "wasm32"))]
mod native {
    pub use hittab_feature_egg::*;

    use hittab_kernel::{CommandEntry, Feature, KernelBuilder};

    use super::EGG;
    use crate::{App, Route};

    impl hittab_feature_egg::EggHost for App {
        fn egg(&self) -> &Egg {
            // Untracked: egg frames step and draw without the view running; `egg::poll` says when
            // the view must rebuild.
            self.kernel.slots.untracked(&EGG)
        }

        fn egg_mut(&mut self) -> &mut Egg {
            self.kernel.slots.get_mut(&EGG)
        }

        fn is_draft_route(&self) -> bool {
            matches!(&*self.route, Route::Draft(_))
        }

        fn interface_sounds(&self) -> bool {
            self.settings.sounds.interface
        }

        fn focus_composer(&mut self) {
            self.composer.focused = true;
        }

        fn is_gpu_renderer(&self) -> bool {
            self.active_renderer().is_gpu()
        }
    }

    /// Kernel feature registration for the new-session Easter egg.
    pub struct EggFeature;

    impl Feature<App> for EggFeature {
        fn id(&self) -> &'static str {
            "feature.egg"
        }

        fn register(&self, builder: &mut KernelBuilder<App>) {
            builder.register_slot(&EGG);
            builder.add_command(
                CommandEntry::from_key(
                    "egg.play",
                    hittab_i18n::key!("rune.egg.play"),
                    crate::commands::order::EGG_PLAY,
                    |s, tx| run_play_command(s, tx),
                )
                .when(|s| can_play_command(s)),
            );
            builder.schedule(crate::tick::stage::INGEST_LOCAL, "egg.poll", |s, now, tx| {
                poll(s, now, tx)
            });
            builder.add_visibility("egg.visibility", |s, shown, tx| visibility(s, shown, tx));
        }
    }
}

#[cfg(not(target_arch = "wasm32"))]
pub use native::*;

#[cfg(target_arch = "wasm32")]
mod web {
    use hittab_kernel::{Feature, KernelBuilder};

    use super::EGG;
    use crate::App;

    #[derive(Default)]
    pub struct Egg;

    /// Kernel feature registration for the no-op browser wordmark slot.
    pub struct EggFeature;

    impl Feature<App> for EggFeature {
        fn id(&self) -> &'static str {
            "feature.egg"
        }

        fn register(&self, builder: &mut KernelBuilder<App>) {
            builder.register_slot(&EGG);
        }
    }

    pub mod view {
        use hittab_ui::palette::Pal;
        use rune::{El, el, row};

        use crate::App;

        /// The flat new-session HitTab wordmark (`new-session/view.tsx:105-113`,
        /// `features/egg/src/view.rs`), without the interactive Easter egg.
        pub fn wordmark(_s: &App, p: &Pal, width: f32, top: Option<f32>, _dark: bool) -> El {
            let width = f64::from(if width > 0.0 { width } else { 1280.0 });
            let span = 0.8 * (width - 48.0).min(720.0);
            let content = (width - 48.0).min(880.0);
            let bx = 24.0 + (width - 48.0 - content) / 2.0 + (content - span) / 2.0;
            let by = f64::from(top.unwrap_or(0.0));
            let bw = span;
            let bh = span * 42.0 / 234.0;
            let pitch = (bw / 78.0).round().max(3.0);
            let sx = (bx + (bw - pitch * 78.0) / 2.0).round();
            let sy = (by + (bh - pitch * 14.0) / 2.0).round();
            let k = (pitch / 3.0) as f32;
            let at = [(sx - bx) as f32, (sy - by) as f32];
            let (stem, weak) = letter_colors(p);
            let (stem, weak) = (stem.alpha(stem.a * 0.16), weak.alpha(weak.a * 0.16));
            let still = logo_at(k, stem, weak).key("wordmark").absolute(at[0], at[1]);
            let boxed =
                el().key("wordmark-box").w(bw as f32).h(bh as f32).instant_changes().child(still);
            row().key("wordmark-row").w_full().justify_center().child(boxed)
        }

        fn logo_at(k: f32, stem: rune::Color, weak: rune::Color) -> El {
            const RECTS: [(f32, f32, f32, f32, bool); 29] = [
                (27., 0., 6., 36., false), (33., 6., 18., 6., false), (45., 12., 6., 24., false), (33., 18., 12., 18., true),
                (66., 0., 6., 3., false), (57., 6., 15., 6., false), (66., 12., 6., 18., false), (57., 30., 24., 6., false),
                (93., 0., 6., 6., false), (87., 6., 24., 6., false), (93., 12., 6., 18., false), (93., 30., 18., 6., false), (99., 18., 12., 12., true),
                (123., 0., 6., 6., false), (117., 6., 24., 6., false), (123., 12., 6., 18., false), (123., 30., 18., 6., false), (129., 18., 12., 12., true),
                (147., 6., 24., 6., false), (165., 12., 6., 24., false), (147., 18., 18., 6., false), (147., 24., 6., 6., false), (147., 30., 18., 6., false), (153., 24., 12., 6., true),
                (177., 0., 6., 36., false), (183., 6., 18., 6., false), (195., 12., 6., 24., false), (183., 30., 12., 6., false), (183., 18., 12., 12., true),
            ];
            let mut logo = el().size(78.0 * 3.0 * k, 14.0 * 3.0 * k).dir(rune::Direction::Ltr);
            for (x, y, w, h, counter) in RECTS {
                logo = logo.child(
                    el().absolute(x * k, y * k).size(w * k, h * k).fill(if counter { weak } else { stem }),
                );
            }
            logo
        }

        fn letter_colors(p: &Pal) -> (rune::Color, rune::Color) {
            let hex = |h: &str| rune::color::hex(h).unwrap_or(rune::Color::BLACK);
            match (p.theme, p.dark) {
                (0, true) => (hex("#7e7e7e"), hex("#343434")),
                (0, false) => (hex("#8f8f8f"), hex("#8f8f8f").alpha(0.3)),
                (_, _) => (p.standard.icon, p.standard.icon.alpha(0.3)),
            }
        }
    }
}

#[cfg(target_arch = "wasm32")]
pub use web::*;
