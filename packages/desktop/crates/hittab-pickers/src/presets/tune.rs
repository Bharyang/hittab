//! Effort & speed tuning bar and speed submenu for the preset menu
//! (`packages/app/src/providers/models/preset-menu.tsx`, `hittab#69456`).

use hittab_kit::model::effort_label;
use hittab_ui::palette::{Elevate as _, Pal};
use rune::{
    Align, Color, Drag, El, Phase, Side, Spring, TextStyle, Transition, Tx, col, icon, row, spacer, text,
};
use rune_theme_opencode::icons as ic;

use super::actions::{flip_speed, open_speeds, set_effort, set_speed};
use super::state::{Row, row_offer};
use super::view::{
    HEADING, ROW_TEXT, SMALL, alt_label, offer_tag, speed_icon,
};
use super::{
    Speed, bolts_of, effort_scale, format_factor, ordered_speeds,
    speed_description, speed_name,
};
use crate::{PickerHost, Pickers};

const SPEED_MENU_W: f32 = 320.0;
const COMPACT_W: f32 = 194.0;
const SPEED_GAP: f32 = 7.0;
const MARGIN: f32 = 8.0;
const LEVEL: TextStyle = TextStyle::new(15.0, 530.0).lh(20.0).tracking(-0.13);
const FOOTNOTE: TextStyle = TextStyle::new(11.0, 440.0).lh(14.0);

/// The knob's diameter, a little over the track's height, and the track's.
const KNOB: f32 = 32.0;
const TRACK_H: f32 = 28.0;

/// The level nearest to a press or drag at `x` along a slider `w` wide.
fn level_at(x: f32, w: f32, count: usize) -> usize {
    let last = count.saturating_sub(1);
    let along = ((x - KNOB / 2.0) / (w - KNOB).max(1.0)).clamp(0.0, 1.0);
    let along = if hittab_i18n::direction() == hittab_i18n::Direction::Rtl { 1.0 - along } else { along };
    (along * last as f32).round() as usize
}

/// The effort slider: a pill filled up to the knob, with a dot at each level.
#[inline(never)]
fn level_slider(p: &Pal, at: Option<usize>, count: usize, value: String) -> El {
    let last = count.saturating_sub(1).max(1);
    let along = at.unwrap_or_default() as f32 / last as f32;
    let dot = |i: usize| {
        let ink = if at.is_some_and(|at| i <= at) { Color::WHITE.alpha(0.55) } else { p.icon_faint };
        rune::el().size(4.0, 4.0).radius(2.0).fill(ink)
    };
    let dots = (0..count).fold(
        row().key("dots").pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).px(KNOB / 2.0 - 2.0).center_y().justify_between(),
        |r, i| r.child(dot(i)),
    );
    let knob = rune::el().key("knob").size(KNOB, KNOB).radius(KNOB / 2.0).fill(Color::WHITE).elevate(p.floating);
    let edge = (KNOB - TRACK_H) / 2.0;
    let fill = rune::el().key("fill").pin(Some(0.0), Some(edge), Some(0.0), Some(edge)).radius(TRACK_H / 2.0).fill(p.bg_accent);
    // The filled part never gets shorter than the knob it ends in.
    let filled = row().key("filled").h(KNOB).w(KNOB).shrink_by(0.0).grow(along).justify_end();
    let lane = row().key("lane").pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0));
    let lane = match at {
        Some(_) => lane.child(filled.child(fill)).child(rune::el().grow(1.0 - along)),
        None => lane,
    };
    let knob_lane = at.map(|_| {
        row().key("knob-lane").pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
            .child(rune::el().grow(along)).child(knob.shrink_by(0.0)).child(rune::el().grow(1.0 - along))
    });
    rune::el()
        .key("model-presets-levels")
        .role("slider")
        .label_static(hittab_i18n::t!("model.presets.effort"))
        .range_value(at.unwrap_or_default() as f64, 0.0, last as f64)
        .range_step(1.0)
        .a11y_value(value)
        .tab_index(-1)
        .preserve_focus_on_press(true)
        .w_full()
        .h(KNOB)
        .child(rune::el().key("track").pin(Some(0.0), Some(edge), Some(0.0), Some(edge)).radius(TRACK_H / 2.0).fill(p.layer2).box_shadow(Pal::ring_in(p.border_muted)))
        .child(lane)
        .child(dots)
        .children(knob_lane)
}

/// The level and the model it is for, between the speed and a way back to the model's own level.
#[inline(never)]
fn level_heading(p: &Pal, level: String, model: &str, speed: Option<El>, reset: Option<El>) -> El {
    let side = || row().w(60.0).shrink_by(0.0).center_y();
    row()
        .key("model-presets-level-heading")
        .w_full()
        .center_y()
        .child(side().children(speed))
        .child(
            col().grow(1.0).shrink().min_w(0.0).items_center()
                .child(text(level).key("level").font(LEVEL).color(p.accent))
                .child(text(model.to_owned()).key("model").font(SMALL).color(p.muted).truncate_fade().max_w_full()),
        )
        .child(side().justify_end().children(reset))
}

#[inline(never)]
fn reset_button_face(p: &Pal, level: &str) -> El {
    let tip = hittab_i18n::t!("rune.models.effort.reset", level = effort_label(level));
    row()
        .key("model-presets-level-reset")
        .role("button")
        .label(tip.clone())
        .help(tip)
        .help_above()
        .tab_index(-1)
        .preserve_focus_on_press(true)
        .size(28.0, 28.0)
        .radius(6.0)
        .center()
        .hover(p.hover)
        .child(icon(&ic::RESET, 16.0).color(p.icon_muted))
}

#[inline(never)]
fn tune_bar_frame(p: &Pal, rows: Vec<El>) -> El {
    col()
        .key("model-presets-tune-wrap")
        .w_full()
        .child(rune::hairline(p.border_muted).w_full())
        .child(col().key("model-presets-tune").w_full().px(12.0).pt(8.0).pb(12.0).gap(10.0).children(rows))
}

pub(super) fn tune_bar<S: PickerHost>(s: &S, p: &Pal, row_item: &Row<'_>, offered: &[Speed]) -> El {
    let levels = effort_scale(row_item.model.effort_levels());
    let speed = speed_button::<S>(s, p, row_item.preset.speed.as_deref(), offered);
    let current = row_item.preset.variant.as_deref();
    let at = levels.iter().position(|level| current == Some(level.as_str()));
    let model = row_item.model.name.as_ref();
    let name = at.map_or_else(|| hittab_i18n::t!("model.presets.effort").to_owned(), |i| effort_label(&levels[i]));
    if levels.len() < 2 {
        let name = if levels.is_empty() { String::new() } else { name };
        return tune_bar_frame(p, vec![level_heading(p, name, model, speed, None)]);
    }
    let own = row_item.model.starting_effort().filter(|own| Some(*own) != current).map(str::to_owned);
    let reset = own.map(|own| {
        reset_button_face(p, &own).on_press(move |s: &mut S, tx: &mut Tx| {
            tx.instant();
            set_effort(s, own.clone(), true);
        })
    });
    let slider = level_slider(p, at, levels.len(), name.clone()).drag_threshold(0.0).on_drag(move |s: &mut S, d: &mut Drag, tx: &mut Tx| {
        if !matches!(d.phase, Phase::Down | Phase::Move) {
            return;
        }
        let to = level_at(d.x, d.w, levels.len());
        if at != Some(to) {
            tx.instant();
            set_effort(s, levels[to].clone(), true);
        }
    });
    tune_bar_frame(p, vec![level_heading(p, name, model, speed, reset), slider])
}

// Inline: a direct toggle and a price menu, including for one alternative.
// Both hit targets use the same actions as Option+F and Option+Shift+F.
fn speed_button<S: PickerHost>(
    s: &S,
    p: &Pal,
    current: Option<&str>,
    offered: &[Speed],
) -> Option<El> {
    if offered.is_empty() {
        return None;
    }
    let target = current.map(str::to_owned).or_else(|| super::toggle_speed(offered))?;
    let mut tip = speed_name(Some(&target));
    if let Some(factor) = speed_factor(Some(&target), offered) {
        tip.push_str(" · ");
        tip.push_str(&format_factor(factor));
    }
    let open = s.pickers().preset_menu.speed_menu.is_open();
    let button = || row().role("button").tab_index(-1).preserve_focus_on_press(true)
        .h(28.0).radius(5.0).center().hover(p.hover).help_above();
    let mark = speed_icon(p, bolts_of(&target, offered));
    let toggle = button()
        .key("model-presets-toggle-speed")
        .checked(current.is_some())
        .label(tip.clone())
        .help(if current.is_some() { speed_name(None) } else { tip })
        .help_keys(vec![alt_label().to_owned(), "F".to_owned()])
        .hover_group()
        // Reserve the same space for the clock, one bolt and two bolts.
        .w(32.0)
        .child(if current.is_some() { mark } else { mark.group_opacity(0.65, 1.0) })
        .on_press(|s: &mut S, tx: &mut Tx| {
            tx.instant();
            flip_speed(s, true);
        });
    let title = hittab_i18n::t!("model.presets.speeds");
    let options = button()
        .key("model-presets-speed")
        .expanded(open)
        .label_static(title)
        .help(title)
        .help_keys(vec![alt_label().to_owned(), if cfg!(target_os = "macos") { "⇧" } else { "Shift" }.to_owned(), "F".to_owned()])
        .w(24.0)
        .child(icon(&ic::CHEVRON_DOWN, 14.0).color(p.icon_muted)
            .icon_rotation(if open { std::f32::consts::PI } else { 0.0 }).motion(Spring::NONE))
        .on_press(|s: &mut S, tx: &mut Tx| {
            tx.instant();
            open_speeds(s, !s.pickers().preset_menu.speed_menu.is_open());
        });
    Some(row()
        .center_y()
        .radius(6.0)
        .fill(if current.is_some() { p.layer2 } else { Color::TRANSPARENT })
        .box_shadow(Pal::ring_in(p.border))
        .child(toggle)
        .child(rune::el().size(1.0, 16.0).fill(p.border))
        .child(options))
}

fn speed_factor(speed: Option<&str>, offered: &[Speed]) -> Option<f64> {
    match speed {
        None => Some(1.0),
        Some(id) => offered
            .iter()
            .find(|sp| sp.id == id)
            .and_then(|sp| sp.factor),
    }
}

pub(super) fn option_key(speed: Option<&str>) -> String {
    format!("speed-option-{}", speed.unwrap_or("standard"))
}

// The official overlay (packages/app/src/providers/models/preset-menu.css) covers the
// selected row. Keep it beside the whole picker whenever at least the compact list fits.
// Rune flips Right to Left and tracks the bottom edge as the picker moves.
fn speed_placement(menu_w: f32, win_w: f32, preferred: f32) -> (&'static str, Side, f32) {
    if let Some([x, _, w, _]) = rune::memo::window_layout("picker-presets-dismiss") {
        let [_, right, _, left] = hittab_ui::style::safe_area();
        // Match anchored_in: intersect the scrim with the safe viewport, then mirror
        // the preferred side just as Rune mirrors Side::Right in RTL.
        let min_x = x.max(left);
        let max_x = (x + w).min(win_w - right);
        let rtl = hittab_i18n::direction() == hittab_i18n::Direction::Rtl;
        let width = rune::memo::window_layout_with("model-presets", move |[px, _, pw, _]| {
            let right = max_x - px - pw - MARGIN - SPEED_GAP;
            let left = px - min_x - MARGIN - SPEED_GAP;
            let primary = if rtl { left } else { right };
            let room = if primary >= SPEED_MENU_W {
                primary
            } else {
                left.max(right)
            };
            if room >= SPEED_MENU_W {
                Some(preferred.min(room.floor()))
            } else {
                (room >= COMPACT_W).then_some(COMPACT_W)
            }
        });
        if let Some(width) = width.flatten() {
            return ("model-presets", Side::Right, width);
        }
    }
    (
        "model-presets-speed",
        Side::Top,
        preferred.min(menu_w - 2.0 * MARGIN),
    )
}

struct SpeedMenuLayout {
    anchor: &'static str,
    side: Side,
    width: f32,
    preferred: f32,
    compact: bool,
    pad: f32,
}

#[inline(never)]
fn speed_submenu_layout(offered: &[Speed], menu_w: f32, win_w: f32) -> SpeedMenuLayout {
    // Leave space for “Fastest” beside a dated promotion, within the parent menu.
    let preferred = if offered.iter().any(|sp| sp.promotion.is_some()) {
        SPEED_MENU_W + 32.0
    } else {
        SPEED_MENU_W
    };
    let (anchor, side, width) = speed_placement(menu_w, win_w, preferred);
    let compact = width < SPEED_MENU_W;
    let pad = if compact { 7.0 } else { 10.0 };
    SpeedMenuLayout {
        anchor,
        side,
        width,
        preferred,
        compact,
        pad,
    }
}

#[inline(never)]
fn speed_submenu_surface_face(p: &Pal, width: f32) -> El {
    col()
        .key("model-presets-speeds")
        .role("menu")
        .label_static(hittab_i18n::t!("model.presets.speeds"))
        .w(width)
        .padding(4.0)
        .radius(8.0)
        .fill(p.layer2)
        .elevate(p.floating)
        .transition(Transition::none())
        .motion(Spring::NONE)
        .preserve_focus_on_press(true)
}

#[inline(never)]
fn speed_option_face(
    p: &Pal,
    pk: &Pickers,
    row_item: &Row<'_>,
    offered: &[Speed],
    sp: Option<&str>,
    is_active: bool,
    layout: &SpeedMenuLayout,
) -> El {
    let checked = row_item.preset.speed.as_deref() == sp;
    let offer = sp.and_then(|id| row_offer(pk, row_item.model, Some(id)));
    let factor = speed_factor(sp, offered);
    let mut opt = row()
        .key(option_key(sp))
        .role("menuitemradio")
        .checked(checked)
        .w_full()
        .h(30.0)
        .px(layout.pad)
        .gap(if layout.compact { 6.0 } else { 8.0 })
        .center_y()
        .radius(5.0)
        .preserve_focus_on_press(true)
        .fill(if is_active {
            p.pressed
        } else {
            Color::TRANSPARENT
        })
        .child(
            row()
                .w(20.0)
                .center()
                .children(sp.map(|id| speed_icon(p, bolts_of(id, offered)))),
        )
        .child(
            text(speed_name(sp))
                .font(ROW_TEXT)
                .color(p.text)
                .truncate_fade()
                .shrink()
                .min_w(0.0),
        )
        .child(
            if layout.compact || (offer.is_some() && layout.width < layout.preferred) {
                spacer()
            } else {
                text(speed_description(sp, offered))
                    .font(ROW_TEXT)
                    .color(p.faint)
                    .truncate_fade()
                    .grow(1.0)
                    .shrink()
                    .min_w(0.0)
            },
        )
        .children(
            offer
                .as_ref()
                .filter(|_| !layout.compact)
                .map(|o| offer_tag(p, super::offer_label(o))),
        )
        .child(
            row()
                .min_w(28.0)
                .justify_end()
                .children(factor.map(|f| text(format_factor(f)).font(SMALL).color(p.muted))),
        )
        .child(
            row()
                .w(14.0)
                .center()
                .children(checked.then(|| icon(&ic::CHECK, 16.0).color(p.icon))),
        );
    if layout.compact
        && let Some(offer) = offer
    {
        opt = opt.help(super::offer_label(&offer));
    }
    if !is_active {
        opt = opt.hover(p.hover);
    }
    opt
}

#[inline(never)]
fn finish_speed_submenu(
    p: &Pal,
    model_name: &str,
    surface: El,
    options: Vec<El>,
    layout: &SpeedMenuLayout,
) -> El {
    let title = hittab_i18n::t!("model.presets.speeds.title", model = model_name);
    let mut list = col().w_full().child(
        row()
            .key("speed-menu-heading")
            .w_full()
            .h(24.0)
            .px(layout.pad)
            .pb(4.0)
            .items_end()
            .child(
                text(title)
                    .font(HEADING)
                    .color(p.faint)
                    .truncate_fade()
                    .shrink()
                    .min_w(0.0),
            ),
    );
    for opt in options {
        list = list.child(opt);
    }
    list = list
        .child(rune::hairline(p.border_muted).w_full().mt(4.0))
        .child(
            row().w_full().px(layout.pad).pt(6.0).pb(4.0).child(
                text(hittab_i18n::t!("model.presets.speeds.footnote"))
                    .font(if layout.compact {
                        TextStyle::new(10.0, 440.0).lh(14.0)
                    } else {
                        FOOTNOTE
                    })
                    .color(p.faint)
                    .shrink()
                    .wrap(),
            ),
        );
    let viewport = col().w_full().min_h(0.0).shrink();
    surface
        .child(hittab_ui::scroller::scroller("speed-options").hidden(viewport, list))
        .anchored_fit(layout.anchor, layout.side, Align::End, SPEED_GAP)
        .anchored_in("picker-presets-dismiss")
        .anchored_round()
}

pub(super) fn speed_submenu<S: PickerHost>(
    s: &S,
    p: &Pal,
    row_item: &Row<'_>,
    offered: &[Speed],
    active_idx: usize,
    menu_w: f32,
    win_w: f32,
) -> El {
    let pk = s.pickers();
    let layout = speed_submenu_layout(offered, menu_w, win_w);
    let surface = speed_submenu_surface_face(p, layout.width)
        .on_press(|_: &mut S| {})
        // Observe instead of adding another scrim: the same press can still choose a
        // different model, change effort or dismiss the picker. The bolt handles its own tap.
        .on_any_press(|_: &mut S, _, point, tx| {
            tx.live_only();
            if (0.0..point.w).contains(&point.x) && (0.0..point.h).contains(&point.y) {
                return;
            }
            tx.read_presented("model-presets-speed", move |s: &mut S, rect, tx| {
                if rect.is_some_and(|([x, y, w, h], _)| {
                    (x..x + w).contains(&point.window_x) && (y..y + h).contains(&point.window_y)
                }) {
                    tx.live_only();
                } else {
                    open_speeds(s, false);
                }
            });
        });

    let ordered = ordered_speeds(offered);
    let mut options = Vec::with_capacity(ordered.len());
    for (place, sp) in ordered.into_iter().enumerate() {
        let face = speed_option_face(
            p,
            pk,
            row_item,
            offered,
            sp.as_deref(),
            place == active_idx,
            &layout,
        );
        options.push(face.on_press(move |s: &mut S, tx: &mut Tx| {
            tx.instant();
            set_speed(s, sp.clone(), true);
        }));
    }
    finish_speed_submenu(p, &row_item.model.name, surface, options, &layout)
}
