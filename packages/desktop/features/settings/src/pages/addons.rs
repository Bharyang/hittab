//! Plugins > Discover: installs a plugin from its GitHub link (`/api/experimental/addon`), and
//! connects the services that sign in from the browser. A link is read first and what it holds is
//! shown; nothing is installed until the person agrees to that.

pub mod apps;

use std::collections::HashSet;
use std::time::Duration;

use hittab_i18n::t;
use hittab_kit::client::Server;
use hittab_kit::servers::ServerKey;
use hittab_ui::palette::{Pal, kit};
use hittab_ui::widgets::{self, button};
use rune::machine::Effects;
use rune::{El, TextEdit, Tx, col, icon, row, spacer, text};
use rune_kit::{Button, ButtonVariant, TextInput};
use rune_theme_opencode::icons as ic;
use serde_json::{Value, json};

use super::{BODY, NAME, NAME_REGULAR, catalog, section};
use crate::host::SettingsHost;
use crate::jobs::{SettingsJob, SettingsRequest};

/// Hundreds of small files, on a slow connection.
const INSTALL_WITHIN: Duration = Duration::from_secs(180);
const PATH: &str = "/api/experimental/addon";
/// Skills named on the card before "and N more".
const SKILLS_SHOWN: usize = 6;

/// Plugins offered by name: `(source, name, icon)`, described by [`about_popular`].
const POPULAR: [(&str, &str, &rune::Icon); 2] = [
    ("heygen-com/hyperframes", "HyperFrames", &ic::OUTLINE_VIDEO),
    ("DietrichGebert/ponytail", "Ponytail", &ic::CODE),
];

fn about_popular(source: &str) -> &'static str {
    if source == POPULAR[0].0 { t!("rune.plugins.popular.hyperframes") } else { t!("rune.plugins.popular.ponytail") }
}

#[derive(Clone, Debug)]
pub struct Tool {
    name: String,
    target: String,
}

/// `Addon.Info` of the server's API.
#[derive(Clone, Debug)]
pub struct Info {
    id: String,
    name: String,
    description: String,
    url: String,
    commit: String,
    license: String,
    /// By name.
    skills: Vec<String>,
    servers: Vec<Tool>,
    unused: Vec<String>,
}

impl Info {
    fn read(v: &Value) -> Option<Self> {
        let words = |v: &Value| v.as_str().unwrap_or_default().to_owned();
        let list = |v: &Value| v.as_array().cloned().unwrap_or_default();
        Some(Self {
            id: v["id"].as_str()?.to_owned(),
            name: v["name"].as_str()?.to_owned(),
            description: words(&v["description"]),
            url: v["url"].as_str()?.to_owned(),
            commit: v["commit"].as_str()?.to_owned(),
            license: words(&v["license"]),
            skills: list(&v["skills"]).iter().map(|x| words(&x["name"])).collect(),
            servers: list(&v["servers"]).iter().map(|x| Tool { name: words(&x["name"]), target: words(&x["target"]) }).collect(),
            unused: list(&v["unused"]).iter().map(words).collect(),
        })
    }
}

#[derive(Default)]
pub enum Stage {
    #[default]
    Idle,
    /// Reading the link failed, or installing what it holds did.
    Failed(String),
    Inspecting,
    /// Shown to the person, who decides.
    Found(Box<Info>),
    Installing(Box<Info>),
    Confirming(String),
    Removing(String),
}

#[derive(Default)]
pub struct State {
    pub source: TextEdit,
    stage: Stage,
    installed: Vec<Info>,
    /// Services being added to the config.
    connecting: HashSet<&'static str>,
}

pub enum Event {
    Inspect(String),
    Inspected(Result<Box<Info>, String>),
    Cancel,
    Install,
    Settled(Result<(), String>),
    AskRemove(String),
    Remove,
}

#[derive(Clone, Debug)]
pub enum Work {
    Load,
    Inspect(String),
    Install { source: String, commit: String },
    Remove(String),
    Connect(&'static str),
}

#[derive(Clone, Debug)]
pub enum Done {
    /// None from a server without add-ons.
    Loaded(Option<Vec<Info>>),
    Inspected(Result<Box<Info>, String>),
    Changed(Result<(), String>),
    Connected(&'static str, Result<(), String>),
}

impl Stage {
    fn step(&mut self, event: Event) -> Effects<Work> {
        match (std::mem::take(self), event) {
            (Stage::Idle | Stage::Failed(_) | Stage::Found(_) | Stage::Confirming(_), Event::Inspect(source)) => {
                *self = Stage::Inspecting;
                return Effects::one(Work::Inspect(source));
            }
            (Stage::Inspecting, Event::Inspected(Ok(info))) => *self = Stage::Found(info),
            (Stage::Inspecting, Event::Inspected(Err(why))) => *self = Stage::Failed(why),
            (Stage::Inspecting | Stage::Found(_) | Stage::Failed(_) | Stage::Confirming(_), Event::Cancel) => {}
            (Stage::Found(info), Event::Install) => {
                let work = Work::Install { source: info.url.clone(), commit: info.commit.clone() };
                *self = Stage::Installing(info);
                return Effects::one(work);
            }
            (Stage::Idle | Stage::Failed(_) | Stage::Found(_) | Stage::Confirming(_), Event::AskRemove(id)) => *self = Stage::Confirming(id),
            (Stage::Confirming(id), Event::Remove) => {
                *self = Stage::Removing(id.clone());
                return Effects::one(Work::Remove(id));
            }
            (Stage::Installing(_) | Stage::Removing(_), Event::Settled(Err(why))) => *self = Stage::Failed(why),
            (Stage::Installing(_) | Stage::Removing(_), Event::Settled(Ok(()))) => {}
            (state, _) => *self = state,
        }
        Effects::none()
    }
}

fn dispatch(host: &mut dyn SettingsHost, event: Event) {
    let works = host.settings_pages_mut().addons.stage.step(event);
    for work in works {
        spawn(host, work);
    }
}

fn spawn(host: &mut dyn SettingsHost, work: Work) {
    let key = host.settings_pages().server.key.clone();
    host.spawn_job(SettingsJob::ForServer { server: key.clone(), request: SettingsRequest::Addons { key, work } });
}

fn writable(host: &mut dyn SettingsHost) -> bool {
    if !host.can_write() {
        host.toast_fail(t!("common.requestFailed").into(), t!("rune.jobs.readOnly").into());
        return false;
    }
    true
}

pub fn load(host: &mut dyn SettingsHost) {
    dispatch(host, Event::Cancel);
    spawn(host, Work::Load);
}

fn inspect(host: &mut dyn SettingsHost, tx: &mut Tx) {
    tx.instant();
    let source = host.settings_pages().addons.source.text.trim().to_owned();
    if !source.is_empty() {
        dispatch(host, Event::Inspect(source));
    }
}

fn connect(host: &mut dyn SettingsHost, id: &'static str, tx: &mut Tx) {
    tx.instant();
    if writable(host) && host.settings_pages_mut().addons.connecting.insert(id) {
        spawn(host, Work::Connect(id));
    }
}

pub(crate) fn apply(host: &mut dyn SettingsHost, key: ServerKey, done: Done, tx: &mut Tx) {
    if let Done::Connected(id, _) = &done {
        host.settings_pages_mut().addons.connecting.remove(id);
    }
    // Settings moved to another server meanwhile, whose own answer is on its way.
    if key != host.settings_pages().server.key {
        if matches!(done, Done::Inspected(_) | Done::Changed(_)) {
            host.settings_pages_mut().addons.stage = Stage::Idle;
        }
        return;
    }
    tx.instant();
    match done {
        Done::Loaded(list) => host.settings_pages_mut().addons.installed = list.unwrap_or_default(),
        Done::Inspected(result) => dispatch(host, Event::Inspected(result)),
        Done::Changed(result) => {
            if result.is_ok() {
                host.settings_pages_mut().addons.source = TextEdit::default();
            }
            dispatch(host, Event::Settled(result));
            spawn(host, Work::Load);
            super::extensions::load(host);
        }
        Done::Connected(_, Ok(())) => super::extensions::load(host),
        Done::Connected(_, Err(why)) => host.toast_fail(t!("common.requestFailed").into(), why),
    }
}

/// Runs one piece of work against the server, off the UI's thread.
pub(crate) async fn run(srv: &Server, work: Work) -> Done {
    match work {
        Work::Load => Done::Loaded(srv.call("GET", PATH, None).await.ok().and_then(|x| x["data"].as_array().map(|list| list.iter().filter_map(Info::read).collect()))),
        Work::Inspect(source) => {
            let answer = srv.call_within("POST", &format!("{PATH}/inspect"), Some(json!({ "source": source })), INSTALL_WITHIN).await;
            Done::Inspected(answer.and_then(|x| Info::read(&x["data"]).map(Box::new).ok_or_else(|| t!("rune.settings.behavior.unsupported").to_owned())))
        }
        Work::Install { source, commit } => {
            let body = json!({ "source": source, "commit": commit });
            Done::Changed(srv.call_within("POST", &format!("{PATH}/install"), Some(body), INSTALL_WITHIN).await.map(|_| ()))
        }
        // An id holds only letters, digits, dots, dashes and underscores.
        Work::Remove(id) => Done::Changed(srv.call("DELETE", &format!("{PATH}/{id}"), None).await.map(|_| ())),
        Work::Connect(id) => {
            let Some(app) = apps::APPS.iter().find(|x| x.id == id) else { return Done::Connected(id, Ok(())) };
            Done::Connected(id, super::own_tools::add_address(srv, app.id, app.url).await)
        }
    }
}

/// Shows an inspected plugin, for the app's sample screens.
pub fn seed(host: &mut dyn SettingsHost, info: &[u8]) {
    if let Some(info) = serde_json::from_slice(info).ok().as_ref().and_then(Info::read) {
        host.settings_pages_mut().addons.stage = Stage::Found(Box::new(info));
    }
}

fn act<H: SettingsHost + 'static>(p: &Pal, key: String, btn: Button, event: impl Fn() -> Event + 'static) -> El {
    btn.on_press(move |s: &mut H, tx: &mut Tx| {
        tx.instant();
        let event = event();
        if matches!(event, Event::Install | Event::Remove) && !writable(s) {
            return;
        }
        dispatch(s, event);
    })
    .build(&kit(p))
    .key(key)
}

fn line(p: &Pal, words: impl Into<String>) -> El {
    text(words.into()).font(BODY).color(p.muted).wrap().w_full()
}

/// What the link holds, exactly as it will be installed, and the choice.
fn card<H: SettingsHost + 'static>(p: &Pal, info: &Info, installing: bool) -> El {
    let names = info.skills.iter().take(SKILLS_SHOWN).map(String::as_str).collect::<Vec<_>>().join(", ");
    let more = info.skills.len().saturating_sub(SKILLS_SHOWN);
    let skills = (!info.skills.is_empty()).then(|| {
        let names = if more > 0 { t!("rune.plugins.card.more", names = names, count = more) } else { names };
        line(p, t!("rune.plugins.card.skills", names = names))
    });
    let tools = info.servers.iter().map(|x| line(p, t!("rune.plugins.card.tool", name = x.name, target = x.target)));
    let unused = (!info.unused.is_empty()).then(|| line(p, t!("rune.plugins.card.unused", names = info.unused.join(", "))));
    let license = if info.license.is_empty() { t!("rune.plugins.card.noLicense").to_owned() } else { info.license.clone() };
    let cancel = act::<H>(p, "addon-cancel".into(), button(t!("common.cancel"), ButtonVariant::Ghost).disabled(installing), || Event::Cancel);
    let label = if installing { t!("rune.plugins.installing") } else { t!("rune.plugins.install") };
    let install = act::<H>(p, "addon-install".into(), button(label, ButtonVariant::Contrast).disabled(installing), || Event::Install);
    col().key("addon-card").w_full().py(16.0).gap(8.0)
        .child(text(info.name.clone()).font(NAME).color(p.text))
        .children((!info.description.is_empty()).then(|| line(p, info.description.clone())))
        .child(line(p, format!("{} · {license}", info.url.trim_start_matches("https://"))))
        .children(skills)
        .children(tools)
        .children(unused)
        .child(text(t!("rune.plugins.card.trust")).font(BODY).color(p.text).wrap().w_full())
        .child(row().w_full().gap(8.0).child(spacer()).child(cancel).child(install))
}

fn link_row<H: SettingsHost + 'static>(p: &Pal, st: &State) -> El {
    let busy = matches!(st.stage, Stage::Inspecting | Stage::Installing(_));
    let failed = match &st.stage {
        Stage::Failed(why) => Some(text(why.clone()).key("addon-failed").role("alert").font(BODY).color(p.danger).wrap().w_full()),
        _ => None,
    };
    let input = TextInput::new(&st.source)
        .large()
        .label(t!("rune.plugins.github.label"))
        .placeholder("github.com/owner/project")
        .width(None)
        .spellcheck(false)
        .disabled(busy)
        .selection_style(p.field_selection)
        .on_edit_opt(|s: &mut H| Some(&mut s.settings_pages_mut().addons.source))
        .on_submit(|s: &mut H, tx: &mut Tx| inspect(s, tx))
        .build(&kit(p))
        .key("addon-source");
    let look = button(if matches!(st.stage, Stage::Inspecting) { t!("rune.plugins.github.reading") } else { t!("rune.plugins.github.look") }, ButtonVariant::Neutral)
        .disabled(busy || st.source.text.trim().is_empty())
        .on_press(|s: &mut H, tx: &mut Tx| inspect(s, tx))
        .build(&kit(p))
        .key("addon-look");
    col().key("addon-link").w_full().py(16.0).gap(10.0)
        .child(text(t!("rune.plugins.github.about")).font(BODY).color(p.muted).wrap().w_full())
        .child(row().w_full().gap(8.0).center_y().child(col().grow(1.0).shrink().min_w(0.0).child(input)).child(look))
        .children(failed)
}

fn item(p: &Pal, key: String, lead: El, name: &str, about: &str, trailing: Vec<El>) -> El {
    row().key(key).w_full().min_h(56.0).py(10.0).gap(12.0).center_y()
        .child(lead)
        .child(
            col().grow(1.0).shrink().min_w(0.0).gap(2.0)
                .child(text(name.to_owned()).font(NAME).color(p.text).truncate())
                .child(text(about.to_owned()).font(BODY).color(p.muted).truncate()),
        )
        .child(row().gap(4.0).center_y().children(trailing))
}

fn installed_row<H: SettingsHost + 'static>(p: &Pal, info: &Info, stage: &Stage) -> El {
    let key = |part: &str| format!("addon-{part}-{}", info.id);
    let controls = match stage {
        Stage::Removing(id) if *id == info.id => vec![text(t!("rune.settings.ownProviders.removing")).font(NAME_REGULAR).color(p.muted)],
        Stage::Confirming(id) if *id == info.id => vec![
            act::<H>(p, key("keep"), button(t!("common.cancel"), ButtonVariant::Ghost), || Event::Cancel),
            act::<H>(p, key("confirm"), button(t!("rune.settings.ownProviders.remove"), ButtonVariant::Danger), || Event::Remove),
        ],
        _ => {
            let id = info.id.clone();
            let busy = matches!(stage, Stage::Installing(_) | Stage::Removing(_) | Stage::Inspecting);
            vec![act::<H>(p, key("remove"), button(t!("rune.settings.ownProviders.remove"), ButtonVariant::GhostMuted).disabled(busy), move || Event::AskRemove(id.clone()))]
        }
    };
    item(p, key("row"), icon(&ic::GITHUB, 16.0).color(p.icon_muted), &info.name, &info.description, controls)
}

fn popular_row<H: SettingsHost + 'static>(p: &Pal, source: &'static str, name: &str, glyph: &'static rune::Icon, busy: bool) -> El {
    let look = button(t!("rune.plugins.github.look"), ButtonVariant::GhostMuted)
        .disabled(busy)
        .on_press(move |s: &mut H, tx: &mut Tx| {
            s.settings_pages_mut().addons.source = TextEdit::new(source);
            inspect(s, tx);
        })
        .build(&kit(p))
        .key(format!("addon-popular-look-{name}"));
    item(p, format!("addon-popular-{name}"), icon(glyph, 16.0).color(p.icon_muted), name, about_popular(source), vec![look])
}

fn app_row<H: SettingsHost + 'static>(s: &H, p: &Pal, dir: &str, app: &'static apps::App, connecting: bool) -> El {
    let here = |dir: &str| s.mcp_servers(dir).and_then(|list| list.iter().find(|x| x.name == app.id));
    let server = Some(dir).filter(|d| !d.is_empty()).and_then(here).or_else(|| here(""));
    let (lead, trailing) = match server {
        Some(server) => (widgets::status_dot(p, server.status.name()), s.mcp_row_trailing(p, dir, server)),
        None => {
            let label = if connecting { t!("rune.plugins.connecting") } else { t!("common.connect") };
            let btn = button(label, ButtonVariant::Neutral)
                .disabled(connecting)
                .on_press(move |s: &mut H, tx: &mut Tx| connect(s, app.id, tx))
                .build(&kit(p))
                .key(format!("addon-connect-{}", app.id));
            (icon(&ic::MCP, 16.0).color(p.icon_muted), btn)
        }
    };
    item(p, format!("addon-app-{}", app.id), lead, app.name, app.about(), vec![trailing])
}

pub fn view<H: SettingsHost + 'static>(s: &H, p: &Pal) -> El {
    let pages = s.settings_pages();
    let st = &pages.addons;
    let first = match &st.stage {
        Stage::Found(info) => card::<H>(p, info, false),
        Stage::Installing(info) => card::<H>(p, info, true),
        _ => link_row::<H>(p, st),
    };
    let busy = matches!(st.stage, Stage::Inspecting | Stage::Installing(_) | Stage::Removing(_));
    let has = |source: &str| st.installed.iter().any(|x| x.url.to_ascii_lowercase().ends_with(&source.to_ascii_lowercase()));
    let mut rows = vec![first];
    rows.extend(st.installed.iter().map(|x| installed_row::<H>(p, x, &st.stage)));
    rows.extend(POPULAR.iter().filter(|x| !has(x.0)).map(|x| popular_row::<H>(p, x.0, x.1, x.2, busy)));
    let dir = pages.extensions.active_dir.as_deref().unwrap_or("");
    let apps = apps::APPS.iter().map(|app| app_row(s, p, dir, app, st.connecting.contains(app.id))).collect();
    col().key("addons").w_full().gap(32.0)
        .child(section(p, "addons-github", Some(t!("rune.plugins.github.title")), catalog(p, "addons-github-list", rows)))
        .child(section(p, "addons-apps", Some(t!("rune.plugins.apps.title")), col().w_full().gap(10.0)
            .child(text(t!("rune.plugins.apps.about")).font(BODY).color(p.muted).wrap().w_full())
            .child(catalog(p, "addons-apps-list", apps))))
}
