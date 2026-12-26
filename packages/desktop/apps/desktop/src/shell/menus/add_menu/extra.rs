//! The + menu's rows past the built-in ones (plugins' own, the connected tools, Add plugins), and
//! what Goal and Plan do.

use hittab_i18n::t;
use rune::{IconSource, Tx};
use rune_theme_opencode::icons;

use crate::App;
use crate::shell::navigation::list::tools;

const TOOL: &str = "tool:";
const ADD: &str = "add-plugins";
const PLAN: &str = "plan";
const BUILD: &str = "build";

/// `(key, title, enabled, icon)`, as a plugin's own rows are.
pub(super) fn items(s: &App) -> Vec<(String, String, bool, Option<IconSource>)> {
    let tools = tools::connected(s).map(|x| (format!("{TOOL}{}", x.name), tools::title(&x.name), true, Some((&icons::MCP).into())));
    crate::plugin_host::commands::composer_add_menu_items(s)
        .into_iter()
        .chain(tools)
        .chain([(ADD.to_owned(), t!("rune.add.plugins.more").to_owned(), true, Some((&icons::EXTENSIONS).into()))])
        .collect()
}

pub(super) fn run(s: &mut App, key: &str, tx: &mut Tx) {
    if key == ADD {
        tools::open_plugins(s, tx);
    } else if let Some(name) = key.strip_prefix(TOOL) {
        start_text(s, &tools::opening(name), tx);
    } else {
        crate::plugin_host::run_menu_item(s, key, "", tx);
    }
}

/// Puts `words` before what is written already and the caret after everything, ready to go on.
pub(crate) fn start_text(s: &mut App, words: &str, tx: &mut Tx) {
    tx.instant();
    if !s.composer.text.starts_with(words) {
        let written = s.composer.text.len();
        s.composer.set_selection(0, 0);
        s.composer.insert(words);
        let end = written + words.len();
        s.composer.set_selection(end, end);
    }
    s.composer.focused = true;
}

pub(super) fn planning(s: &App) -> bool {
    use crate::pickers::PickerHost as _;
    s.selection().agent == PLAN
}

/// Plan mode is the `plan` agent; leaving it goes back to `build`.
pub(super) fn toggle_plan(s: &mut App) {
    use crate::pickers::PickerHost as _;
    let to = if planning(s) { BUILD } else { PLAN };
    if !s.composer_ext.pickers.catalog.agents.iter().any(|x| x == to) {
        return;
    }
    let scope = s.picker_scope();
    let draft = s.picker_draft();
    let mut selection = s.selection();
    selection.agent = to.to_owned();
    s.composer_ext.pickers.pick(scope.clone(), selection, draft);
    crate::pickers::saved::save(s, &scope);
    crate::plugin_host::bump_scope(crate::plugin_host::SurfaceScope::Composer);
    s.composer.focused = true;
}
