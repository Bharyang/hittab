//! The send button is HitTab's cat. It carries an arrow while there is something to send, looks
//! around while the agent works (its two open eyes are the pause sign), and sleeps on a play sign
//! while the work is paused.

use rune::{AnimRate, Beat, Color, Direction, Easing, El, Icon, LoopSpec, Sequence, el, icon};

use super::{composer_fill, stop_glyph_swap, submit_ink};
use crate::palette::{Pal, over};

/// What the cat shows, which is also what a press on it does.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Face {
    /// Sends what is written.
    Send,
    /// Runs the shell command that is written.
    Run,
    /// The agent works: a press pauses it.
    Awake,
    /// The work is paused: a press carries on with it.
    Asleep,
}

/// The cat stands [`OVER`] past its 28 pt slot on every side, so that its face has room under its ears.
const SIZE: f32 = 32.0;
const OVER: f32 = 2.0;

/// The cat in the button's slot, dimmed when there is nothing to press. `still` keeps it from moving.
pub fn cat(p: &Pal, face: Face, live: bool, still: bool) -> El {
    let ink = submit_ink(p, composer_fill(p), live);
    let layer = |shape: &'static Icon, color: Color| icon(shape, SIZE).key(shape.name).absolute(0.0, 0.0).color(color);
    let head = if live {
        let (shade, amount) = if p.dark { (Color::BLACK, 0.08) } else { (Color::WHITE, 0.12) };
        layer(&HEAD, p.q.submit).group_color(over(p.q.submit, shade, amount))
    } else {
        layer(&HEAD, p.q.submit.alpha(p.q.submit.a * 0.4))
    };
    // A theme that forces its colours leaves no room for pink.
    let cheeks = || (!p.forced).then(|| layer(&CHEEKS, Color::srgb(0xff7a9c).alpha(0.8)));
    let (key, layers, moves) = match face {
        Face::Send => ("send", vec![layer(&ARROW, ink)], STAY),
        Face::Run => ("run", vec![layer(&RETURN, ink)], STAY),
        Face::Awake => {
            let eyes = layer(&EYES, ink);
            let mut layers = if still {
                vec![eyes]
            } else {
                let lasting = |beats| LoopSpec::sequence(Sequence::new(beats).repeating().fps(AnimRate::DEFAULT_ICON_FPS));
                vec![eyes.looping(lasting(LOOK)), layer(&LIDS, ink).looping(lasting(BLINK))]
            };
            layers.push(layer(&MOUTH, ink));
            layers.extend(cheeks());
            ("awake", layers, HOP)
        }
        Face::Asleep => {
            let zed = |key: &'static str, (x, y, size): (f32, f32, f32), delay: f64| {
                let zed = icon(&ZED, size).key(key).absolute(x, y).color(p.icon_muted);
                if still { zed } else { zed.looping(LoopSpec::sequence(Sequence::new(RISE).delay(delay))) }
            };
            let mut layers = vec![
                layer(&LEFT_LID, ink),
                // One eye opens for a pointer that comes near.
                layer(&RIGHT_LID, ink).group_opacity(1.0, 0.0),
                layer(&RIGHT_EYE, ink).group_opacity(0.0, 1.0),
                layer(&PLAY, ink),
            ];
            layers.extend(cheeks());
            layers.push(zed("zed", (24.3, -6.0, 8.0), 0.25));
            layers.push(zed("small-zed", (30.0, -10.8, 6.0), 0.6));
            ("asleep", layers, NOD)
        }
    };
    let cat = el()
        .key("cat")
        .absolute(-OVER, -OVER)
        .size(SIZE, SIZE)
        .dir(Direction::Ltr)
        .a11y_hidden()
        .child(head)
        .child(el().key(key).absolute(0.0, 0.0).size(SIZE, SIZE).children(layers).transition(stop_glyph_swap()));
    if still { cat } else { cat.looping(LoopSpec::sequence(Sequence::new(moves))) }
}

/// Eyes open: a blink, a look to either side, and a blink on the way back.
const LOOK: &[Beat] = &[
    Beat::new(0.0),
    Beat::new(1.9),
    Beat::new(1.96).opacity(0.0),
    Beat::new(2.12).opacity(0.0),
    Beat::new(2.18),
    Beat::new(3.55),
    Beat::new(3.7).translate(-1.4, 0.0),
    Beat::new(4.35).translate(-1.4, 0.0),
    Beat::new(4.52).translate(1.4, 0.0),
    Beat::new(5.3).translate(1.4, 0.0),
    Beat::new(5.36).translate(1.4, 0.0).opacity(0.0),
    Beat::new(5.44).opacity(0.0),
    Beat::new(5.52),
    Beat::new(7.2),
];
/// The lids, shown for as long as [`LOOK`] hides the eyes.
const BLINK: &[Beat] = &[
    Beat::new(0.0).opacity(0.0),
    Beat::new(1.9).opacity(0.0),
    Beat::new(1.96),
    Beat::new(2.12),
    Beat::new(2.18).opacity(0.0),
    Beat::new(5.3).opacity(0.0),
    Beat::new(5.36),
    Beat::new(5.44),
    Beat::new(5.52).opacity(0.0),
    Beat::new(7.2).opacity(0.0),
];
/// Waking up.
const HOP: &[Beat] = &[
    Beat::new(0.0),
    Beat::new(0.12).translate(0.0, -3.0).easing(Easing::EASE_OUT),
    Beat::new(0.25).easing(Easing::EASE_IN),
    Beat::new(0.32).translate(0.0, -0.9).easing(Easing::EASE_OUT),
    Beat::new(0.4).easing(Easing::EASE_IN),
];
/// Falling asleep.
const NOD: &[Beat] = &[Beat::new(0.0), Beat::new(0.35).translate(0.0, 1.4), Beat::new(0.75)];
/// A movement that has played starts again only once another took its place, so a cat that doesn't
/// move has one too.
const STAY: &[Beat] = &[Beat::new(0.0), Beat::new(0.01)];
/// A "z" floating off the sleeping cat, where it stays.
const RISE: &[Beat] =
    &[Beat::new(0.0).opacity(0.0).scale(0.6).translate(-2.5, 4.0), Beat::new(0.6).easing(Easing::EASE_OUT)];

static HEAD: Icon = Icon {
    name: "cat-head",
    view: 28.0,
    body: r#"<path d="M3.3 3.1C3.2 1.5 4.9 .6 6.1 1.6L10.8 5.4C12.9 5.05 15.1 5.05 17.2 5.4L21.9 1.6C23.1 .6 24.8 1.5 24.7 3.1L24.9 9.6C26.6 11.9 27.4 14.3 27.2 17.1C26.7 24 21.6 27.6 14 27.6C6.4 27.6 1.3 24 .8 17.1C.6 14.3 1.4 11.9 3.1 9.6Z" fill="currentColor"/>"#,
};
static ARROW: Icon = Icon {
    name: "cat-arrow",
    view: 28.0,
    body: r#"<path d="M14 21.6V11.6M9.3 15.9L14 11.2L18.7 15.9" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
static RETURN: Icon = Icon {
    name: "cat-return",
    view: 28.0,
    body: r#"<path d="M19 11.2V15.2C19 16.6 18.2 17.4 16.8 17.4H9.4M12.4 14.2L9.2 17.4L12.4 20.6" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
static EYES: Icon = Icon {
    name: "cat-eyes",
    view: 28.0,
    body: r#"<rect x="7.4" y="11.6" width="3.2" height="7.4" rx="1.6" fill="currentColor"/><rect x="17.4" y="11.6" width="3.2" height="7.4" rx="1.6" fill="currentColor"/>"#,
};
static RIGHT_EYE: Icon = Icon {
    name: "cat-right-eye",
    view: 28.0,
    body: r#"<rect x="17.4" y="11.6" width="3.2" height="7.4" rx="1.6" fill="currentColor"/>"#,
};
static LIDS: Icon = Icon {
    name: "cat-lids",
    view: 28.0,
    body: r#"<path d="M6.4 14.2C7.2 16.6 10.8 16.6 11.6 14.2M16.4 14.2C17.2 16.6 20.8 16.6 21.6 14.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>"#,
};
static LEFT_LID: Icon = Icon {
    name: "cat-left-lid",
    view: 28.0,
    body: r#"<path d="M6.4 14.2C7.2 16.6 10.8 16.6 11.6 14.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>"#,
};
static RIGHT_LID: Icon = Icon {
    name: "cat-right-lid",
    view: 28.0,
    body: r#"<path d="M16.4 14.2C17.2 16.6 20.8 16.6 21.6 14.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>"#,
};
static MOUTH: Icon = Icon {
    name: "cat-mouth",
    view: 28.0,
    body: r#"<path d="M11.1 20.4C11.2 22.8 14 22.8 14 20.4C14 22.8 16.8 22.8 16.9 20.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
static CHEEKS: Icon = Icon {
    name: "cat-cheeks",
    view: 28.0,
    body: r#"<ellipse cx="5" cy="20.4" rx="1.9" ry="1.2" fill="currentColor"/><ellipse cx="23" cy="20.4" rx="1.9" ry="1.2" fill="currentColor"/>"#,
};
static PLAY: Icon = Icon {
    name: "cat-play",
    view: 28.0,
    body: r#"<path d="M11.6 18.7C11.6 17.95 12.35 17.5 13 17.95L16.6 20.65C17.1 21.05 17.1 21.85 16.6 22.25L13 24.95C12.35 25.4 11.6 24.95 11.6 24.2Z" fill="currentColor"/>"#,
};
static ZED: Icon = Icon {
    name: "cat-zed",
    view: 8.0,
    body: r#"<path d="M2 1.8H6L2 6.2H6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>"#,
};
