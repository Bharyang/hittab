//! HitTab's busy glyph: a six-rayed spark of round dots that blooms outward from its centre, each
//! ray a beat behind the one before it. Every spark on screen shares the wall clock's phase.

use rune::{Color, Cycle, DotCycle, DotCycleDot, El, el};

/// The square box the dots are placed in.
const VIEW: f32 = 16.0;
/// Seconds from one bloom to the next.
const PERIOD: f32 = 1.6;
const FPS: f32 = 30.0;
/// A dot's opacity through one bloom: it lights fast, then dims away.
const BLOOM: &[(f32, f32)] = &[(0.0, 0.2), (0.16, 1.0), (0.42, 0.72), (0.78, 0.24), (1.0, 0.2)];

/// A round dot by its top left corner; `still` is its opacity at rest, `phase` when it lights.
const fn dot(x: f32, y: f32, size: f32, still: f32, phase: f32) -> DotCycleDot {
    DotCycleDot { x, y, size, radius: size / 2.0, still, cycle: Some(Cycle { period: PERIOD, phase, stops: BLOOM, still, fps: FPS }) }
}

/// The centre, then the inner and the outer dot of each ray, clockwise from 12 o'clock.
const DOTS: [DotCycleDot; 13] = [
    dot(6.70, 6.70, 2.6, 1.0, 0.0),
    dot(6.90, 3.80, 2.2, 0.85, 0.12),
    dot(9.58, 5.35, 2.2, 0.85, 0.15),
    dot(9.58, 8.45, 2.2, 0.85, 0.18),
    dot(6.90, 10.00, 2.2, 0.85, 0.21),
    dot(4.22, 8.45, 2.2, 0.85, 0.24),
    dot(4.22, 5.35, 2.2, 0.85, 0.27),
    dot(7.15, 1.05, 1.7, 0.5, 0.26),
    dot(12.43, 4.10, 1.7, 0.5, 0.29),
    dot(12.43, 10.20, 1.7, 0.5, 0.32),
    dot(7.15, 13.25, 1.7, 0.5, 0.35),
    dot(1.87, 10.20, 1.7, 0.5, 0.38),
    dot(1.87, 4.10, 1.7, 0.5, 0.41),
];

/// The same spark holding still, which wakes no frames.
const STILL: [DotCycleDot; 13] = {
    let mut dots = DOTS;
    let mut i = 0;
    while i < dots.len() {
        dots[i].cycle = None;
        i += 1;
    }
    dots
};

fn glyph(size: f32, color: Color, fps: f32, dots: &'static [DotCycleDot]) -> El {
    el().role("progressbar")
        .label(rune::labels::label(rune::Label::Loading))
        .size(size, size)
        .pixel_snap(false)
        .dot_cycle(DotCycle { view: VIEW, color, fps, dots, essential: false })
        .key("ring")
}

/// The spark at `size`; `slow` samples it at 8 Hz, for screens drawn in software.
pub fn spark(size: f32, color: Color, slow: bool) -> El {
    glyph(size, color, if slow { 8.0 } else { FPS }, &DOTS)
}

/// The spark at rest.
pub fn still(size: f32, color: Color) -> El {
    glyph(size, color, 1.0, &STILL)
}
