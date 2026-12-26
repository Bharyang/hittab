//! Moving the open chat to another project: the submenu that lists them, and the move. The server moves it when
//! the work in hand reaches a safe point, and the files stay where they are.

use hittab_i18n::t;
use hittab_kit::client::Server;
use hittab_ui::popup::{Item, Menu};
use rune::Tx;
use std::time::Duration;

use crate::App;
use crate::jobs::Apply;

const PREFIX: &str = "move:";
/// The destination starts its own tools before the server answers.
const PATIENCE: Duration = Duration::from_secs(60);

/// The projects the open chat isn't in. None when there is nowhere to go.
pub(crate) fn submenu(s: &App) -> Option<Menu> {
    let here = hittab_kit::path::same_directory_key(&s.session(s.active_session_id()?)?.directory);
    let items: Vec<Item> = s
        .used_projects()
        .into_iter()
        .filter(|p| !p.directory.is_empty() && hittab_kit::path::same_directory_key(&p.directory) != here)
        .map(|p| Item::new(format!("{PREFIX}{}", p.directory), p.name.clone()))
        .collect();
    (!items.is_empty()).then(|| Menu::new(t!("rune.move.title")).items(items))
}

/// Whether `picked` was one of the submenu's, and so was moved.
pub(crate) fn pick(s: &mut App, picked: &str, tx: &mut Tx) -> bool {
    let Some(directory) = picked.strip_prefix(PREFIX).map(str::to_owned) else { return false };
    let Some(session) = s.active_session_id().map(str::to_owned) else { return true };
    tx.instant();
    s.job_async(move |srv: Server| async move {
        let answer = srv.move_session_within(&session, &directory, PATIENCE).await;
        Box::new(move |s: &mut App, _: &mut Tx| match answer {
            Ok(()) => {
                s.fetch_info(&session);
                crate::status_toast::succeed(s, t!("rune.move.done"), directory);
            }
            Err(e) => crate::status_toast::failed_wire(s, t!("rune.move.failed"), &e),
        }) as Apply
    });
    true
}
