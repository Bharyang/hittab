//! HitTab's busy glyph: eight thin rays that fade one after another, so it turns without rotating,
//! after Affect UI's thinking loader (MIT). Every glyph on screen shares the wall clock's phase.

use rune::{Color, Cycle, DotCycle, DotCycleDot, El, el};

/// The square box the dots are placed in.
const VIEW: f32 = 16.0;
/// Seconds for the light to go once round.
const PERIOD: f32 = 0.8;
const FPS: f32 = 30.0;
/// A ray's opacity through one round: it lights at once, then fades until its next turn.
const FADE: &[(f32, f32)] = &[(0.0, 1.0), (1.0, 0.2)];

/// One round dot of ray `ray`, by its top left corner; `still` is its opacity at rest.
const fn dot(x: f32, y: f32, ray: u8) -> DotCycleDot {
    let still = 0.3 + 0.1 * ray as f32;
    let cycle = Some(Cycle { period: PERIOD, phase: ray as f32 / 8.0 * PERIOD, stops: FADE, still, fps: FPS });
    DotCycleDot { x, y, size: 1.2, radius: 0.6, still, cycle }
}

/// Eight thin rays, clockwise from 12 o'clock, each drawn as four overlapping dots.
const DOTS: [DotCycleDot; 32] = [
    dot(7.40, 4.00, 0),
    dot(7.40, 3.10, 0),
    dot(7.40, 2.20, 0),
    dot(7.40, 1.30, 0),
    dot(9.80, 5.00, 1),
    dot(10.44, 4.36, 1),
    dot(11.08, 3.72, 1),
    dot(11.71, 3.09, 1),
    dot(10.80, 7.40, 2),
    dot(11.70, 7.40, 2),
    dot(12.60, 7.40, 2),
    dot(13.50, 7.40, 2),
    dot(9.80, 9.80, 3),
    dot(10.44, 10.44, 3),
    dot(11.08, 11.08, 3),
    dot(11.71, 11.71, 3),
    dot(7.40, 10.80, 4),
    dot(7.40, 11.70, 4),
    dot(7.40, 12.60, 4),
    dot(7.40, 13.50, 4),
    dot(5.00, 9.80, 5),
    dot(4.36, 10.44, 5),
    dot(3.72, 11.08, 5),
    dot(3.09, 11.71, 5),
    dot(4.00, 7.40, 6),
    dot(3.10, 7.40, 6),
    dot(2.20, 7.40, 6),
    dot(1.30, 7.40, 6),
    dot(5.00, 5.00, 7),
    dot(4.36, 4.36, 7),
    dot(3.72, 3.72, 7),
    dot(3.09, 3.09, 7),
];

/// The same spark holding still, which wakes no frames.
const STILL: [DotCycleDot; 32] = {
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
