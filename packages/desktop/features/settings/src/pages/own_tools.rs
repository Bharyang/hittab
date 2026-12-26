//! Settings > Extensions > Added by you: MCP servers and plugins, added, changed and removed in the
//! server's global config (`PATCH /api/experimental/config` `mcp.servers` and `plugins`), so
//! nobody has to edit a file for them.

use std::collections::HashMap;

use hittab_i18n::t;
use hittab_kit::client::Server;
use hittab_kit::servers::ServerKey;
use hittab_ui::palette::{Pal, kit};
use hittab_ui::widgets::button;
use rune::machine::Effects;
use rune::{El, Key, KeyEvent, TextEdit, Tx, col, icon, row, spacer, text};
use rune_kit::{Button, ButtonVariant, TextInput};
use rune_theme_opencode::icons as ic;
use serde_json::{Map, Value, json};

use super::{BODY, NAME, NAME_REGULAR, catalog, section};
use super::ExtensionsTab;
use crate::host::SettingsHost;
use crate::jobs::{SettingsJob, SettingsRequest};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// An MCP server this computer runs.
    Command,
    /// An MCP server at a web address.
    Address,
    Plugin,
}

/// One entry of the global config. `extra` is a command's environment or an address's headers.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Tool {
    kind: Kind,
    name: String,
    target: String,
    extra: String,
    /// Holds only what the form writes, so saving it again loses nothing.
    editable: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Field {
    Name,
    Target,
    Extra,
}

const FIELDS: [Field; 3] = [Field::Name, Field::Target, Field::Extra];

#[derive(Clone, Debug, PartialEq, Eq)]
enum Problem {
    Wrong(Field),
    Taken,
    Server(String),
}

pub struct Form {
    kind: Kind,
    /// Changes the one of this name.
    changing: bool,
    fields: [TextEdit; 3],
    problem: Option<Problem>,
}

impl Form {
    fn new(kind: Kind, tool: Option<&Tool>) -> Box<Form> {
        let words = tool.map_or_else(Default::default, |x| [x.name.clone(), x.target.clone(), x.extra.clone()]);
        let mut fields = words.map(|w| TextEdit::new(&w));
        fields[usize::from(tool.is_some() || kind == Kind::Plugin)].focused = true;
        Box::new(Form { kind, changing: tool.is_some(), fields, problem: None })
    }

    fn text(&self, field: Field) -> &str {
        self.fields[field as usize].text.trim()
    }

    fn read(&self, taken: &[Tool]) -> Result<Save, Problem> {
        let target = self.text(Field::Target);
        let name = if self.kind == Kind::Plugin { target } else { self.text(Field::Name) }.to_owned();
        if name.is_empty() {
            return Err(Problem::Wrong(if self.kind == Kind::Plugin { Field::Target } else { Field::Name }));
        }
        if !self.changing && taken.iter().any(|x| x.name == name && (x.kind == Kind::Plugin) == (self.kind == Kind::Plugin)) {
            return Err(Problem::Taken);
        }
        let extra = || pairs(self.text(Field::Extra)).ok_or(Problem::Wrong(Field::Extra));
        let info = match self.kind {
            Kind::Plugin if target.starts_with('-') || target.contains(char::is_whitespace) => return Err(Problem::Wrong(Field::Target)),
            Kind::Plugin => Value::Bool(true),
            Kind::Command => {
                let command = words(target).filter(|w| !w.is_empty()).ok_or(Problem::Wrong(Field::Target))?;
                with(json!({ "type": "local", "command": command }), "environment", extra()?)
            }
            Kind::Address => {
                let host = target.strip_prefix("https://").or_else(|| target.strip_prefix("http://"));
                if host.is_none_or(|h| h.is_empty() || h.starts_with('/') || h.contains(char::is_whitespace)) {
                    return Err(Problem::Wrong(Field::Target));
                }
                with(json!({ "type": "remote", "url": target }), "headers", extra()?)
            }
        };
        Ok(Save { kind: self.kind, name, info })
    }
}

fn with(mut info: Value, key: &str, extra: Map<String, Value>) -> Value {
    if !extra.is_empty() {
        info[key] = extra.into();
    }
    info
}

/// Words as a terminal splits them, with quotes around the ones that hold spaces. A backslash is
/// an ordinary character, as in Windows paths.
fn words(line: &str) -> Option<Vec<String>> {
    let (mut out, mut word, mut quote) = (Vec::new(), None::<String>, None);
    for c in line.chars() {
        match quote {
            Some(q) if c == q => quote = None,
            None if c == '"' || c == '\'' => {
                quote = Some(c);
                word.get_or_insert_default();
            }
            None if c.is_whitespace() => out.extend(word.take()),
            _ => word.get_or_insert_default().push(c),
        }
    }
    out.extend(word);
    quote.is_none().then_some(out)
}

/// `NAME=value` words.
fn pairs(line: &str) -> Option<Map<String, Value>> {
    words(line)?.into_iter().map(|w| {
        let (name, value) = w.split_once('=')?;
        (!name.is_empty()).then(|| (name.to_owned(), Value::String(value.to_owned())))
    }).collect()
}

/// `word` as [`words`] reads it back, unless it holds both kinds of quote.
fn quoted(word: &str) -> Option<String> {
    let plain = !word.is_empty() && !word.contains(|c: char| c.is_whitespace() || c == '"' || c == '\'');
    if plain {
        return Some(word.to_owned());
    }
    ['"', '\''].into_iter().find(|q| !word.contains(*q)).map(|q| format!("{q}{word}{q}"))
}

#[derive(Default)]
pub enum Stage {
    #[default]
    Idle,
    Editing(Box<Form>),
    Saving(Box<Form>),
    Confirming(Kind, String),
    Removing(Kind, String),
}

#[derive(Default)]
pub struct State {
    pub stage: Stage,
    servers: HashMap<ServerKey, Vec<Tool>>,
}

pub enum Event {
    Add(Kind),
    Edit(Tool),
    Pick(Kind),
    Cancel,
    Submit { taken: Vec<Tool> },
    AskRemove(Kind, String),
    Remove,
    Settled(Result<(), String>),
}

#[derive(Clone)]
pub struct Save {
    kind: Kind,
    name: String,
    info: Value,
}

// Its environment and headers stay out of any trace of the jobs.
impl std::fmt::Debug for Save {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Save").field("kind", &self.kind).field("name", &self.name).finish_non_exhaustive()
    }
}

#[derive(Clone, Debug)]
pub enum Work {
    Load,
    Save(Save),
    Remove(Kind, String),
}

#[derive(Clone, Debug)]
pub enum Done {
    Loaded(Option<Vec<Tool>>),
    /// The entries as they read after the change, or why it failed.
    Changed(Result<Vec<Tool>, String>),
}

impl Stage {
    fn step(&mut self, event: Event) -> Effects<Work> {
        match (std::mem::take(self), event) {
            (Stage::Idle | Stage::Confirming(..), Event::Add(kind)) => *self = Stage::Editing(Form::new(kind, None)),
            (Stage::Idle | Stage::Confirming(..), Event::Edit(tool)) => *self = Stage::Editing(Form::new(tool.kind, Some(&tool))),
            (Stage::Idle | Stage::Confirming(..), Event::AskRemove(kind, name)) => *self = Stage::Confirming(kind, name),
            (Stage::Editing(_) | Stage::Confirming(..), Event::Cancel) => {}
            (Stage::Editing(mut form), Event::Pick(kind)) => {
                form.kind = kind;
                form.problem = None;
                *self = Stage::Editing(form);
            }
            (Stage::Editing(mut form), Event::Submit { taken }) => match form.read(&taken) {
                Err(problem) => {
                    form.problem = Some(problem);
                    *self = Stage::Editing(form);
                }
                Ok(save) => {
                    form.problem = None;
                    *self = Stage::Saving(form);
                    return Effects::one(Work::Save(save));
                }
            },
            (Stage::Confirming(kind, name), Event::Remove) => {
                *self = Stage::Removing(kind, name.clone());
                return Effects::one(Work::Remove(kind, name));
            }
            (Stage::Saving(mut form), Event::Settled(Err(why))) => {
                form.problem = Some(Problem::Server(why));
                *self = Stage::Editing(form);
            }
            (Stage::Saving(_) | Stage::Removing(..), Event::Settled(_)) => {}
            (state, _) => *self = state,
        }
        Effects::none()
    }

    pub fn blur(&mut self) {
        if let Stage::Editing(form) = self {
            form.fields.iter_mut().for_each(|f| f.focused = false);
        }
    }
}

fn dispatch(host: &mut dyn SettingsHost, event: Event) {
    let works = host.settings_pages_mut().own_tools.stage.step(event);
    for work in works {
        spawn(host, work);
    }
}

fn spawn(host: &mut dyn SettingsHost, work: Work) {
    let key = host.settings_pages().server.key.clone();
    host.spawn_job(SettingsJob::ForServer { server: key.clone(), request: SettingsRequest::OwnTools { key, work } });
}

/// Reads the entries when the page or a tab of it opens, on a clean form.
pub fn load(host: &mut dyn SettingsHost) {
    dispatch(host, Event::Cancel);
    spawn(host, Work::Load);
}

pub fn add(host: &mut dyn SettingsHost, kind: Kind, tx: &mut Tx) {
    tx.instant();
    dispatch(host, Event::Add(kind));
}

fn submit(host: &mut dyn SettingsHost, tx: &mut Tx) {
    tx.instant();
    if !host.can_write() {
        host.toast_fail(t!("common.requestFailed").into(), t!("rune.jobs.readOnly").into());
        return;
    }
    let taken = listed(host).to_vec();
    dispatch(host, Event::Submit { taken });
}

fn listed(host: &dyn SettingsHost) -> &[Tool] {
    let pages = host.settings_pages();
    pages.own_tools.servers.get(&pages.server.key).map_or(&[], Vec::as_slice)
}

pub(crate) fn apply(host: &mut dyn SettingsHost, key: ServerKey, done: Done, tx: &mut Tx) {
    tx.instant();
    match done {
        Done::Loaded(None) => {}
        Done::Loaded(Some(list)) => {
            host.settings_pages_mut().own_tools.servers.insert(key, list);
        }
        Done::Changed(Ok(list)) => {
            host.settings_pages_mut().own_tools.servers.insert(key, list);
            dispatch(host, Event::Settled(Ok(())));
            super::extensions::load(host);
        }
        Done::Changed(Err(why)) => {
            // The form shows its own failure; a removal has no form.
            if matches!(host.settings_pages().own_tools.stage, Stage::Removing(..)) {
                host.toast_fail(t!("common.requestFailed").into(), why.clone());
            }
            dispatch(host, Event::Settled(Err(why)));
        }
    }
}

/// Lists what a server's `/api/config` answer holds, for the app's sample screens.
pub fn seed(host: &mut dyn SettingsHost, config: &[u8]) {
    let key = host.settings_pages().server.key.clone();
    host.settings_pages_mut().own_tools.servers.insert(key, parse(config).unwrap_or_default());
}

fn parse(bytes: &[u8]) -> Result<Vec<Tool>, String> {
    let entries: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let mut out: Vec<Tool> = Vec::new();
    for entry in entries.as_array().into_iter().flatten().take_while(|e| e["type"] != "directory").filter(|e| e["type"] == "document") {
        for (name, info) in entry["info"]["mcp"]["servers"].as_object().into_iter().flatten() {
            let tool = read_mcp(name, info);
            out.retain(|x| x.kind == Kind::Plugin || x.name != tool.name);
            out.push(tool);
        }
        for item in entry["info"]["plugins"].as_array().into_iter().flatten() {
            let Some(name) = item.as_str().or_else(|| item["package"].as_str()).filter(|n| !n.starts_with('-')) else { continue };
            if !out.iter().any(|x| x.kind == Kind::Plugin && x.name == name) {
                out.push(Tool { kind: Kind::Plugin, name: name.to_owned(), target: String::new(), extra: String::new(), editable: false });
            }
        }
    }
    Ok(out)
}

fn read_mcp(name: &str, info: &Value) -> Tool {
    let remote = info["type"] == "remote";
    let extra_key = if remote { "headers" } else { "environment" };
    let own = ["type", if remote { "url" } else { "command" }, extra_key];
    let target = if remote {
        info["url"].as_str().map(str::to_owned)
    } else {
        info["command"].as_array().and_then(|c| c.iter().map(|w| quoted(w.as_str()?)).collect::<Option<Vec<_>>>()).map(|c| c.join(" "))
    };
    let extra = info[extra_key].as_object().map_or(Some(String::new()), |all| {
        all.iter().map(|(k, v)| quoted(&format!("{k}={}", v.as_str()?))).collect::<Option<Vec<_>>>().map(|x| x.join(" "))
    });
    let editable = target.is_some() && extra.is_some() && info.as_object().is_some_and(|o| o.keys().all(|k| own.contains(&k.as_str())));
    Tool {
        kind: if remote { Kind::Address } else { Kind::Command },
        name: name.to_owned(),
        target: target.unwrap_or_default(),
        extra: extra.unwrap_or_default(),
        editable,
    }
}

/// Runs one piece of work against the server, off the UI's thread.
pub(crate) async fn run(srv: &Server, work: Work) -> Done {
    let (kind, name, info) = match work {
        Work::Load => return Done::Loaded(srv.get_json_with("/api/config", parse).await.ok()),
        Work::Save(save) => (save.kind, save.name, save.info),
        Work::Remove(kind, name) => (kind, name, Value::Null),
    };
    Done::Changed(change(srv, kind, name, info).await)
}

/// Adds the MCP server at `url` to the server's config, called `name`.
pub(super) async fn add_address(srv: &Server, name: &str, url: &str) -> Result<(), String> {
    change(srv, Kind::Address, name.to_owned(), json!({ "type": "remote", "url": url })).await.map(|_| ())
}

async fn change(srv: &Server, kind: Kind, name: String, info: Value) -> Result<Vec<Tool>, String> {
    let keep = !info.is_null();
    let entry = json!({ name.as_str(): info });
    let body = if kind == Kind::Plugin { json!({ "plugins": entry }) } else { json!({ "mcp": { "servers": entry } }) };
    srv.call("PATCH", "/api/experimental/config", Some(body)).await?;
    let list = srv.get_json_with("/api/config", parse).await.map_err(|e| e.to_string())?;
    let there = list.iter().any(|x| x.name == name && (x.kind == Kind::Plugin) == (kind == Kind::Plugin));
    // A server too old for this answers as if it saved it.
    if there == keep { Ok(list) } else { Err(t!("rune.settings.behavior.unsupported").into()) }
}

fn field_mut(host: &mut dyn SettingsHost, field: Field) -> Option<&mut TextEdit> {
    match &mut host.settings_pages_mut().own_tools.stage {
        Stage::Editing(form) => Some(&mut form.fields[field as usize]),
        _ => None,
    }
}

fn act<H: SettingsHost + 'static>(p: &Pal, key: &str, btn: Button, event: impl Fn() -> Event + 'static) -> El {
    btn.on_press(move |s: &mut H, tx: &mut Tx| {
        tx.instant();
        dispatch(s, event());
    })
    .build(&kit(p))
    .key(key.to_owned())
}

fn input<H: SettingsHost + 'static>(form: &Form, p: &Pal, field: Field, saving: bool) -> El {
    let (key, label, hint, wrong_text) = match (field, form.kind) {
        (Field::Name, _) => ("own-tool-name", t!("rune.settings.ownProviders.name"), t!("rune.settings.ownTools.name.hint"), t!("rune.settings.ownProviders.name.wrong")),
        (Field::Target, Kind::Command) => ("own-tool-target", t!("rune.settings.ownTools.command"), "npx -y @modelcontextprotocol/server-memory", t!("rune.settings.ownTools.command.wrong")),
        (Field::Target, Kind::Address) => ("own-tool-target", t!("rune.settings.ownTools.address"), "https://mcp.example.com/mcp", t!("rune.settings.ownProviders.url.wrong")),
        (Field::Target, Kind::Plugin) => ("own-tool-target", t!("rune.settings.ownTools.package"), t!("rune.settings.ownTools.package.hint"), t!("rune.settings.ownTools.package.wrong")),
        (Field::Extra, Kind::Address) => ("own-tool-extra", t!("rune.settings.ownTools.headers"), "Authorization=\"Bearer abc123\"", t!("rune.settings.ownTools.pairs.wrong")),
        (Field::Extra, _) => ("own-tool-extra", t!("rune.settings.ownTools.environment"), "API_KEY=abc123", t!("rune.settings.ownTools.pairs.wrong")),
    };
    let first = if form.kind == Kind::Plugin { Field::Target } else { Field::Name };
    let problem = match &form.problem {
        Some(Problem::Wrong(at)) if *at == field => Some(wrong_text),
        Some(Problem::Taken) if field == first => Some(t!("rune.settings.ownTools.taken")),
        _ => None,
    };
    let mut e = TextInput::new(&form.fields[field as usize])
        .large()
        .label(label)
        .placeholder(hint)
        .width(None)
        .spellcheck(false)
        .disabled(saving || (form.changing && field == Field::Name))
        .invalid(problem.is_some())
        .selection_style(p.field_selection)
        .on_edit_opt(move |s: &mut H| field_mut(s, field))
        .on_submit(|s: &mut H, tx: &mut Tx| submit(s, tx))
        .on_key(|s: &mut H, ev: &KeyEvent, tx: &mut Tx| {
            let escape = ev.key == Key::Escape;
            if escape {
                tx.instant();
                dispatch(s, Event::Cancel);
            }
            escape
        });
    if let Some(problem) = problem {
        e = e.description(problem);
    }
    let e = e.build(&kit(p)).key(key);
    let e = if field == if form.changing { Field::Target } else { first } { e.autofocus() } else { e };
    col().w_full().gap(6.0).child(text(label).font(NAME).color(p.text)).child(e)
}

fn form_view<H: SettingsHost + 'static>(form: &Form, p: &Pal, saving: bool) -> El {
    let pick = |kind: Kind, key: &'static str, label: &'static str| {
        let on = form.kind == kind;
        let btn = button(label, if on { ButtonVariant::Neutral } else { ButtonVariant::GhostMuted }).disabled(saving);
        act::<H>(p, key, btn, move || Event::Pick(kind)).checked(on)
    };
    let kinds = (form.kind != Kind::Plugin).then(|| {
        col().w_full().gap(6.0)
            .child(text(t!("rune.settings.ownTools.runs")).font(NAME).color(p.text))
            .child(row().role("group").label_static(t!("rune.settings.ownTools.runs")).gap(4.0)
                .child(pick(Kind::Command, "own-tool-command", t!("rune.settings.ownTools.runs.command")))
                .child(pick(Kind::Address, "own-tool-address", t!("rune.settings.ownTools.runs.address"))))
    });
    let save = button(if saving { t!("rune.settings.ownProviders.saving") } else { t!("common.save") }, ButtonVariant::Contrast)
        .disabled(saving)
        .on_press(|s: &mut H, tx: &mut Tx| submit(s, tx))
        .build(&kit(p))
        .key("own-tool-save");
    let cancel = act::<H>(p, "own-tool-cancel", button(t!("common.cancel"), ButtonVariant::Ghost).disabled(saving), || Event::Cancel);
    let failed = match &form.problem {
        Some(Problem::Server(why)) => Some(text(why.clone()).key("own-tool-failed").role("alert").font(BODY).color(p.danger).wrap().w_full()),
        _ => None,
    };
    let shown = FIELDS.into_iter().filter(|f| form.kind != Kind::Plugin || *f == Field::Target);
    col().key("own-tool-form").w_full().py(16.0).gap(16.0)
        .children(kinds)
        .children(shown.map(|f| input::<H>(form, p, f, saving)))
        .children(failed)
        .child(row().w_full().gap(8.0).child(spacer()).child(cancel).child(save))
}

fn tool_row<H: SettingsHost + 'static>(p: &Pal, tool: &Tool, stage: &Stage) -> El {
    let (kind, name) = (tool.kind, tool.name.clone());
    let key = |part: &str| format!("own-tool-{part}-{}", tool.name);
    let is = |at: &Kind, n: &String| *at == kind && *n == tool.name;
    let controls = match stage {
        Stage::Removing(at, n) if is(at, n) => vec![text(t!("rune.settings.ownProviders.removing")).font(NAME_REGULAR).color(p.muted)],
        Stage::Confirming(at, n) if is(at, n) => vec![
            act::<H>(p, &key("keep"), button(t!("common.cancel"), ButtonVariant::Ghost), || Event::Cancel),
            act::<H>(p, &key("confirm"), button(t!("rune.settings.ownProviders.remove"), ButtonVariant::Danger), || Event::Remove),
        ],
        _ => {
            let change = tool.clone();
            let edit = tool.editable.then(|| act::<H>(p, &key("edit"), button(t!("common.edit"), ButtonVariant::GhostMuted), move || Event::Edit(change.clone())));
            let gone = act::<H>(p, &key("remove"), button(t!("rune.settings.ownProviders.remove"), ButtonVariant::GhostMuted), move || Event::AskRemove(kind, name.clone()));
            edit.into_iter().chain([gone]).collect()
        }
    };
    let about = (!tool.target.is_empty()).then(|| text(tool.target.clone()).font(BODY).color(p.muted).truncate());
    row().key(key("row")).w_full().min_h(56.0).py(10.0).gap(12.0).center_y()
        .child(icon(&ic::CUBE, 16.0).color(p.icon_muted))
        .child(
            col().grow(1.0).shrink().min_w(0.0).gap(2.0)
                .child(text(tool.name.clone()).font(NAME).color(p.text).truncate())
                .children(about),
        )
        .child(row().gap(4.0).center_y().children(controls))
}

/// The section under a tab: what the person added, then the button or the form that adds one.
pub fn view<H: SettingsHost + 'static>(s: &H, p: &Pal, tab: ExtensionsTab) -> El {
    let plugins = match tab {
        ExtensionsTab::Discover => return super::addons::view(s, p),
        ExtensionsTab::Mcps => false,
        ExtensionsTab::Plugins => true,
        ExtensionsTab::Skills => return rune::el(),
    };
    let stage = &s.settings_pages().own_tools.stage;
    let (form, saving) = match stage {
        Stage::Editing(form) => (Some(form), false),
        Stage::Saving(form) => (Some(form), true),
        _ => (None, false),
    };
    let form = form.filter(|f| (f.kind == Kind::Plugin) == plugins);
    let changing = form.filter(|f| f.changing).map(|f| f.text(Field::Name));
    let mut rows: Vec<El> = listed(s).iter()
        .filter(|x| (x.kind == Kind::Plugin) == plugins && Some(x.name.as_str()) != changing)
        .map(|x| tool_row::<H>(p, x, stage))
        .collect();
    let (about, label, kind) = if plugins {
        (t!("rune.settings.ownTools.plugins.description"), t!("rune.settings.ownTools.plugins.add"), Kind::Plugin)
    } else {
        (t!("rune.settings.ownTools.mcps.description"), t!("rune.settings.ownTools.mcps.add"), Kind::Command)
    };
    rows.push(match form {
        Some(form) => form_view::<H>(form, p, saving),
        None => row().key("own-tool-add-row").w_full().py(16.0).gap(16.0).center_y()
            .child(text(about).font(BODY).color(p.muted).wrap().grow(1.0).shrink().min_w(0.0))
            .child(
                button(label, ButtonVariant::Neutral)
                    .icon(&ic::PLUS)
                    .on_press(move |s: &mut H, tx: &mut Tx| add(s, kind, tx))
                    .build(&kit(p))
                    .key("own-tool-add"),
            ),
    });
    section(p, "own-tools-section", Some(t!("rune.settings.ownTools.title")), catalog(p, "own-tools", rows))
}
