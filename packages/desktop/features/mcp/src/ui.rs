//! MCP's host adapter; shared controls and dialog chrome live in hittab-ui.

use rune::{Cx, El};
use hittab_ui::palette::Pal;
use hittab_ui::widgets::{DialogSize, Fit};
use crate::McpHost;
pub(crate) use hittab_ui::widgets::{BODY, LABEL, DIALOG_CLOSE, button, status_row, modal};
pub use hittab_ui::widgets::{status_ink, status_dot};
pub(crate) use hittab_ui::dialog::TITLE;

pub(crate) fn dialog_window<H: McpHost + 'static>(s: &H, cx: &Cx<H>) -> [f32; 2] {
    hittab_ui::widgets::dialog_window(cx, s.zoom())
}

pub(crate) fn fixed_modal(key: &str, p: &Pal, size: DialogSize, win: [f32; 2], card: El) -> Vec<El> {
    hittab_ui::widgets::sized_modal(key, p, size, Fit::Fixed, win, card)
}
