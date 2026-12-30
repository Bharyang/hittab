//! Settings > Providers > Your own providers: any OpenAI or Anthropic compatible API by its
//! address and key, kept in the server's global config (`PATCH /api/experimental/config`
//! `providers`) and credential store, so nobody has to edit a file to add one.

use std::collections::HashMap;

use hittab_i18n::t;
use hittab_kit::client::Server;
use hittab_kit::servers::ServerKey;
use hittab_ui::palette::{Pal, kit};
use hittab_ui::widgets::{self, button};
use rune::machine::Effects;
use rune::{El, Key, KeyEvent, TextEdit, Tx, col, row, spacer, text};
use rune_kit::{Button, ButtonVariant, TextInput};
use rune_theme_opencode::icons as ic;
use serde_json::{Value, json};

use super::{BODY, NAME, NAME_REGULAR, catalog, section};
use crate::host::SettingsHost;
use crate::jobs::{SettingsJob, SettingsRequest};

const OPENAI: &str = "@hittab/ai/providers/openai-compatible";
const ANTHROPIC: &str = "@hittab/ai/providers/anthropic-compatible";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Api {
    OpenAi,
    Anthropic,
}

/// A provider with its own address in the server's global config.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Own {
    id: String,
    name: String,
    url: String,
    api: Api,
    models: Vec<String>,
    /// Holds only what the form writes, so saving it again loses nothing.
    editable: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Field {
    Name,
    Url,
    Key,
    Models,
}

const FIELDS: [Field; 4] = [Field::Name, Field::Url, Field::Key, Field::Models];

#[derive(Clone, Debug, PartialEq, Eq)]
enum Problem {
    Missing(Field),
    Server(String),
}

pub struct Form {
    /// The provider being changed; a new one is named when it is first saved.
    id: Option<String>,
    api: Api,
    fields: [TextEdit; 4],
    problem: Option<Problem>,
}

impl Form {
    fn new(own: Option<&Own>) -> Box<Form> {
        let words = own.map_or_else(Default::default, |o| [o.name.clone(), o.url.clone(), String::new(), o.models.join(", ")]);
        let mut fields = words.map(|w| TextEdit::new(&w));
        fields[0].focused = true;
        Box::new(Form { id: own.map(|o| o.id.clone()), api: own.map_or(Api::OpenAi, |o| o.api), fields, problem: None })
    }

    fn text(&self, field: Field) -> &str {
        self.fields[field as usize].text.trim()
    }

    /// What to save, or the field that still needs something.
    fn read(&self, taken: &[String]) -> Result<Save, Field> {
        let name = self.text(Field::Name).to_owned();
        if name.is_empty() {
            return Err(Field::Name);
        }
        // People paste the address of one call as often as the API's own.
        let url = self.text(Field::Url).trim_end_matches('/');
        let url = ["/chat/completions", "/messages", "/models"].iter().find_map(|end| url.strip_suffix(end)).unwrap_or(url).to_owned();
        let host = url.strip_prefix("https://").or_else(|| url.strip_prefix("http://"));
        if host.is_none_or(|h| h.is_empty() || h.starts_with('/') || h.contains(char::is_whitespace)) {
            return Err(Field::Url);
        }
        let models: Vec<String> = self.text(Field::Models).split([',', '\n']).map(str::trim).filter(|m| !m.is_empty()).map(str::to_owned).collect();
        // Only the OpenAI kind of API can be asked which models it has.
        if models.is_empty() && self.api == Api::Anthropic {
            return Err(Field::Models);
        }
        let id = self.id.clone().unwrap_or_else(|| new_id(&name, taken));
        Ok(Save { id, name, url, api: self.api, models, key: self.text(Field::Key).to_owned() })
    }
}

/// A name's letters and digits, joined by dashes, that no other provider has.
fn new_id(name: &str, taken: &[String]) -> String {
    let words: Vec<String> = name.split(|c: char| !c.is_ascii_alphanumeric()).filter(|w| !w.is_empty()).map(str::to_ascii_lowercase).collect();
    let base = if words.is_empty() { "provider".to_owned() } else { words.join("-") };
    if !taken.contains(&base) {
        return base;
    }
    (2..).map(|n| format!("{base}-{n}")).find(|id| !taken.contains(id)).unwrap_or(base)
}

#[derive(Default)]
pub enum Stage {
    #[default]
    Idle,
    Editing(Box<Form>),
    Saving(Box<Form>),
    Confirming(String),
    Removing(String),
}

#[derive(Default)]
pub struct State {
    pub stage: Stage,
    servers: HashMap<ServerKey, Vec<Own>>,
}

pub enum Event {
    Add,
    Edit(Own),
    Pick(Api),
    Cancel,
    Submit { taken: Vec<String> },
    AskRemove(String),
    Remove,
    Settled(Result<(), String>),
}

#[derive(Clone)]
pub struct Save {
    id: String,
    name: String,
    url: String,
    api: Api,
    models: Vec<String>,
    key: String,
}

// Its key stays out of any trace of the jobs.
impl std::fmt::Debug for Save {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Save").field("id", &self.id).field("url", &self.url).finish_non_exhaustive()
    }
}

#[derive(Clone, Debug)]
pub enum Work {
    Load,
    Save(Save),
    Remove(String),
}

#[derive(Clone, Debug)]
pub enum Done {
    Loaded(Option<Vec<Own>>),
    /// The providers as they read after the change, or why it failed.
    Changed(Result<Vec<Own>, String>),
}

impl Stage {
    fn step(&mut self, event: Event) -> Effects<Work> {
        match (std::mem::take(self), event) {
            (Stage::Idle | Stage::Confirming(_), Event::Add) => *self = Stage::Editing(Form::new(None)),
            (Stage::Idle | Stage::Confirming(_), Event::Edit(own)) => *self = Stage::Editing(Form::new(Some(&own))),
            (Stage::Idle | Stage::Confirming(_), Event::AskRemove(id)) => *self = Stage::Confirming(id),
            (Stage::Editing(_) | Stage::Confirming(_), Event::Cancel) => {}
            (Stage::Editing(mut form), Event::Pick(api)) => {
                form.api = api;
                form.problem = None;
                *self = Stage::Editing(form);
            }
            (Stage::Editing(mut form), Event::Submit { taken }) => match form.read(&taken) {
                Err(field) => {
                    form.problem = Some(Problem::Missing(field));
                    *self = Stage::Editing(form);
                }
                Ok(save) => {
                    // A failure can come after the server took it, so trying again changes the same one.
                    form.id = Some(save.id.clone());
                    form.problem = None;
                    *self = Stage::Saving(form);
                    return Effects::one(Work::Save(save));
                }
            },
            (Stage::Confirming(id), Event::Remove) => {
                *self = Stage::Removing(id.clone());
                return Effects::one(Work::Remove(id));
            }
            (Stage::Saving(mut form), Event::Settled(Err(why))) => {
                form.problem = Some(Problem::Server(why));
                *self = Stage::Editing(form);
            }
            (Stage::Saving(_) | Stage::Removing(_), Event::Settled(_)) => {}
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
    let works = host.settings_pages_mut().own_providers.stage.step(event);
    for work in works {
        spawn(host, work);
    }
}

fn spawn(host: &mut dyn SettingsHost, work: Work) {
    let key = host.settings_pages().server.key.clone();
    host.spawn_job(SettingsJob::ForServer { server: key.clone(), request: SettingsRequest::OwnProviders { key, work } });
}

/// Reads the providers when the page opens, on a clean form.
pub fn load(host: &mut dyn SettingsHost) {
    dispatch(host, Event::Cancel);
    spawn(host, Work::Load);
}

/// Opens the form for a new provider, from the page's button and from the connect list.
pub fn add(host: &mut dyn SettingsHost, tx: &mut Tx) {
    tx.instant();
    dispatch(host, Event::Add);
}

fn submit(host: &mut dyn SettingsHost, tx: &mut Tx) {
    tx.instant();
    if !host.can_write() {
        host.toast_fail(t!("common.requestFailed").into(), t!("rune.jobs.readOnly").into());
        return;
    }
    let taken = host.integrations(None).unwrap_or_default().iter().map(|i| i.id.clone())
        .chain(host.provider_rows(None).into_iter().map(|r| r.id))
        .chain(listed(host).iter().map(|o| o.id.clone()))
        .collect();
    dispatch(host, Event::Submit { taken });
}

fn listed(host: &dyn SettingsHost) -> &[Own] {
    let pages = host.settings_pages();
    pages.own_providers.servers.get(&pages.server.key).map_or(&[], Vec::as_slice)
}

pub(crate) fn apply(host: &mut dyn SettingsHost, key: ServerKey, done: Done, tx: &mut Tx) {
    tx.instant();
    match done {
        Done::Loaded(None) => {}
        Done::Loaded(Some(list)) => {
            host.settings_pages_mut().own_providers.servers.insert(key, list);
        }
        Done::Changed(Ok(list)) => {
            host.settings_pages_mut().own_providers.servers.insert(key, list);
            dispatch(host, Event::Settled(Ok(())));
            host.sync_catalogs(None);
        }
        Done::Changed(Err(why)) => {
            // The form shows its own failure; a removal has no form.
            if matches!(host.settings_pages().own_providers.stage, Stage::Removing(_)) {
                host.toast_fail(t!("common.requestFailed").into(), why.clone());
            }
            dispatch(host, Event::Settled(Err(why)));
        }
    }
}

/// Lists what a server's `/api/config` answer holds, for the app's sample screens.
pub fn seed(host: &mut dyn SettingsHost, config: &[u8]) {
    let key = host.settings_pages().server.key.clone();
    host.settings_pages_mut().own_providers.servers.insert(key, parse(config).unwrap_or_default());
}

fn parse(bytes: &[u8]) -> Result<Vec<Own>, String> {
    let entries: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let global = entries.as_array().into_iter().flatten().take_while(|e| e["type"] != "directory").filter(|e| e["type"] == "document");
    let mut out: Vec<Own> = Vec::new();
    for (id, info) in global.filter_map(|e| e["info"]["providers"].as_object()).flatten() {
        let Some(url) = info["settings"]["baseURL"].as_str() else { continue };
        let only = |value: &Value, keys: &[&str]| value.as_object().is_none_or(|o| o.keys().all(|k| keys.contains(&k.as_str())));
        let models = info["models"].as_object();
        let plain = only(info, &["name", "package", "settings", "discovery", "models"])
            && only(&info["settings"], &["baseURL"])
            && models.is_none_or(|m| m.values().all(|v| only(v, &[])));
        let package = info["package"].as_str();
        let own = Own {
            id: id.clone(),
            name: info["name"].as_str().unwrap_or(id).to_owned(),
            url: url.to_owned(),
            api: if package == Some(ANTHROPIC) { Api::Anthropic } else { Api::OpenAi },
            models: models.map(|m| m.keys().cloned().collect()).unwrap_or_default(),
            editable: plain && matches!(package, Some(OPENAI | ANTHROPIC)),
        };
        out.retain(|o| o.id != own.id);
        out.push(own);
    }
    Ok(out)
}

/// Runs one piece of work against the server, off the UI's thread.
pub(crate) async fn run(srv: &Server, work: Work) -> Done {
    match work {
        Work::Load => Done::Loaded(srv.get_json_with("/api/config", parse).await.ok()),
        Work::Save(save) => Done::Changed(store(srv, save).await),
        Work::Remove(id) => Done::Changed(remove(srv, &id).await),
    }
}

async fn read_back(srv: &Server) -> Result<Vec<Own>, String> {
    srv.get_json_with("/api/config", parse).await.map_err(|e| e.to_string())
}

async fn credentials(srv: &Server, id: &str) -> Vec<String> {
    let connections = srv.integration(id, None).await.map(|i| i.connections).unwrap_or_default();
    connections.iter().filter(|c| c.credential).map(|c| c.id.clone()).collect()
}

async fn store(srv: &Server, save: Save) -> Result<Vec<Own>, String> {
    let mut info = json!({
        "name": save.name,
        "package": match save.api { Api::OpenAi => OPENAI, Api::Anthropic => ANTHROPIC },
        "settings": { "baseURL": save.url },
    });
    if save.models.is_empty() {
        info["discovery"] = json!({ "format": "openai" });
    } else {
        info["models"] = save.models.into_iter().map(|m| (m, json!({}))).collect::<serde_json::Map<_, _>>().into();
    }
    // The key goes to the credential store, never into the config file.
    if !save.key.is_empty() {
        let before = credentials(srv, &save.id).await;
        srv.call("POST", "/api/credential", Some(json!({
            "integrationID": save.id,
            "label": save.name,
            "value": { "type": "key", "key": save.key },
        }))).await?;
        for old in &before {
            srv.credential_remove(old).await?;
        }
    }
    srv.call("PATCH", "/api/experimental/config", Some(json!({ "providers": { save.id.as_str(): info } }))).await?;
    let list = read_back(srv).await?;
    // A server too old for this answers as if it saved it.
    if !list.iter().any(|o| o.id == save.id) {
        return Err(t!("rune.settings.behavior.unsupported").into());
    }
    Ok(list)
}

async fn remove(srv: &Server, id: &str) -> Result<Vec<Own>, String> {
    let own = read_back(srv).await?.into_iter().find(|o| o.id == id);
    // An address set by hand on a known provider leaves that provider and its sign-in in place.
    let keys = if own.is_some_and(|o| o.editable) { credentials(srv, id).await } else { Vec::new() };
    srv.call("PATCH", "/api/experimental/config", Some(json!({ "providers": { id: null } }))).await?;
    for key in &keys {
        srv.credential_remove(key).await?;
    }
    read_back(srv).await
}

fn field_mut(host: &mut dyn SettingsHost, field: Field) -> Option<&mut TextEdit> {
    match &mut host.settings_pages_mut().own_providers.stage {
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
    let (key, label, hint) = match field {
        Field::Name => ("own-provider-name", t!("rune.settings.ownProviders.name"), t!("rune.settings.ownProviders.name.hint")),
        Field::Url => ("own-provider-url", t!("rune.settings.ownProviders.url"), match form.api {
            Api::OpenAi => "https://api.example.com/v1",
            Api::Anthropic => "https://api.example.com/v1",
        }),
        Field::Key => ("own-provider-key", t!("rune.settings.ownProviders.key"), if form.id.is_some() { t!("rune.settings.ownProviders.key.keep") } else { t!("rune.settings.ownProviders.key.hint") }),
        Field::Models => ("own-provider-models", t!("rune.settings.ownProviders.models"), match form.api {
            Api::OpenAi => t!("rune.settings.ownProviders.models.find"),
            Api::Anthropic => t!("rune.settings.ownProviders.models.hint"),
        }),
    };
    let wrong = form.problem == Some(Problem::Missing(field));
    let mut e = TextInput::new(&form.fields[field as usize])
        .large()
        .label(label)
        .placeholder(hint)
        .width(None)
        .spellcheck(false)
        .disabled(saving)
        .invalid(wrong)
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
    if field == Field::Key {
        e = e.secure();
    }
    if wrong {
        e = e.description(match field {
            Field::Url => t!("rune.settings.ownProviders.url.wrong"),
            Field::Models => t!("rune.settings.ownProviders.models.wrong"),
            Field::Name | Field::Key => t!("rune.settings.ownProviders.name.wrong"),
        });
    }
    let e = e.build(&kit(p)).key(key);
    let e = if field == Field::Name { e.autofocus() } else { e };
    col().w_full().gap(6.0).child(text(label).font(NAME).color(p.text)).child(e)
}

fn form_view<H: SettingsHost + 'static>(form: &Form, p: &Pal, saving: bool) -> El {
    let pick = |api: Api, key: &'static str, label: &'static str| {
        let on = form.api == api;
        let btn = button(label, if on { ButtonVariant::Neutral } else { ButtonVariant::GhostMuted }).disabled(saving);
        act::<H>(p, key, btn, move || Event::Pick(api)).checked(on)
    };
    let kinds = col().w_full().gap(6.0)
        .child(text(t!("rune.settings.ownProviders.api")).font(NAME).color(p.text))
        .child(row().role("group").label_static(t!("rune.settings.ownProviders.api")).gap(4.0)
            .child(pick(Api::OpenAi, "own-provider-openai", t!("rune.settings.ownProviders.api.openai")))
            .child(pick(Api::Anthropic, "own-provider-anthropic", t!("rune.settings.ownProviders.api.anthropic"))));
    let save = button(if saving { t!("rune.settings.ownProviders.saving") } else { t!("common.save") }, ButtonVariant::Contrast)
        .disabled(saving)
        .on_press(|s: &mut H, tx: &mut Tx| submit(s, tx))
        .build(&kit(p))
        .key("own-provider-save");
    let cancel = act::<H>(p, "own-provider-cancel", button(t!("common.cancel"), ButtonVariant::Ghost).disabled(saving), || Event::Cancel);
    let failed = match &form.problem {
        Some(Problem::Server(why)) => Some(text(why.clone()).key("own-provider-failed").role("alert").font(BODY).color(p.danger).wrap().w_full()),
        _ => None,
    };
    let mut e = col().key("own-provider-form").w_full().py(16.0).gap(16.0);
    for field in FIELDS {
        if field == Field::Key {
            e = e.child(kinds.clone());
        }
        e = e.child(input::<H>(form, p, field, saving));
    }
    e.children(failed).child(row().w_full().gap(8.0).child(spacer()).child(cancel).child(save))
}

fn own_row<H: SettingsHost + 'static>(p: &Pal, own: &Own, stage: &Stage, refused: bool) -> El {
    let id = own.id.clone();
    let key = |part: &str| format!("own-provider-{part}-{}", own.id);
    let controls = match stage {
        Stage::Removing(gone) if *gone == own.id => vec![text(t!("rune.settings.ownProviders.removing")).font(NAME_REGULAR).color(p.muted)],
        Stage::Confirming(asked) if *asked == own.id => vec![
            act::<H>(p, &key("keep"), button(t!("common.cancel"), ButtonVariant::Ghost), || Event::Cancel),
            act::<H>(p, &key("confirm"), button(t!("rune.settings.ownProviders.remove"), ButtonVariant::Danger), || Event::Remove),
        ],
        _ => {
            let change = own.clone();
            let edit = own.editable.then(|| act::<H>(p, &key("edit"), button(t!("common.edit"), ButtonVariant::GhostMuted), move || Event::Edit(change.clone())));
            let gone = act::<H>(p, &key("remove"), button(t!("rune.settings.ownProviders.remove"), ButtonVariant::GhostMuted), move || Event::AskRemove(id.clone()));
            edit.into_iter().chain([gone]).collect()
        }
    };
    row().key(key("row")).w_full().min_h(56.0).py(10.0).gap(12.0).center_y()
        .child(widgets::provider_mark(&own.id, p.icon))
        .child(
            col().grow(1.0).shrink().min_w(0.0).gap(2.0)
                .child(text(own.name.clone()).font(NAME).color(p.text).truncate())
                .child(text(own.url.clone()).font(BODY).color(p.muted).truncate())
                .children(refused.then(|| text(t!("rune.settings.ownProviders.refused")).key("refused").font(BODY).color(p.danger).wrap())),
        )
        .child(row().gap(4.0).center_y().children(controls))
}

/// The section: the person's own providers, then the button or the form that adds one.
pub fn view<H: SettingsHost + 'static>(s: &H, p: &Pal) -> El {
    let stage = &s.settings_pages().own_providers.stage;
    let (form, saving) = match stage {
        Stage::Editing(form) => (Some(form), false),
        Stage::Saving(form) => (Some(form), true),
        _ => (None, false),
    };
    let changing = form.and_then(|f| f.id.as_deref());
    // The server marks a saved key the provider turned down as needing a new one.
    let refused = |id: &str| s.integrations(None).unwrap_or_default().iter()
        .any(|i| i.id == id && i.connections.iter().any(|c| c.credential && c.status.is_some()));
    let mut rows: Vec<El> = listed(s).iter().filter(|o| Some(o.id.as_str()) != changing).map(|o| own_row::<H>(p, o, stage, refused(&o.id))).collect();
    rows.push(match form {
        Some(form) => form_view::<H>(form, p, saving),
        None => row().key("own-provider-add-row").w_full().py(16.0).gap(16.0).center_y()
            .child(text(t!("rune.settings.ownProviders.description")).font(BODY).color(p.muted).wrap().grow(1.0).shrink().min_w(0.0))
            .child(
                button(t!("rune.settings.ownProviders.add"), ButtonVariant::Neutral)
                    .icon(&ic::PLUS)
                    .on_press(|s: &mut H, tx: &mut Tx| add(s, tx))
                    .build(&kit(p))
                    .key("own-provider-add"),
            ),
    });
    section(p, "own-providers-section", Some(t!("rune.settings.ownProviders.title")), catalog(p, "own-providers", rows))
}
