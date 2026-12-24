//! Settings > Behavior: how the agent works and what it may do unasked, over the server's global config, which
//! otherwise has to be edited by hand (`GET /api/config`, `PATCH /api/experimental/config`).

use std::collections::HashMap;

use hittab_i18n::{I18N, Key, key, t};
use hittab_kit::servers::ServerKey;
use hittab_kit::wire_error::WireError;
use hittab_ui::palette::Pal;
use hittab_ui::popup::PopupHost;
use rune::{El, col};
use serde_json::{Value, json};

use super::{header, page, section, select_cb};
use crate::host::SettingsHost;
use crate::jobs::{SettingsJob, SettingsRequest};
use crate::{list, setting, switch};

/// One option: where it lives in the config, and what the server does while it is unset.
#[derive(Clone, Copy)]
pub struct Opt {
    pub target: &'static str,
    /// The action of a permission after `permissions`, or the place of a switch.
    path: &'static [&'static str],
    pub title: Key,
    pub description: Key,
    default: bool,
    pub keywords: &'static str,
}

/// Where the lean level lives, the one option here with more than on and off.
const LEAN: &[&str] = &["lean"];

const CHATS: &[Opt] = &[
    Opt { target: "settings-behavior-snapshots", path: &["snapshots"], title: key!("rune.settings.behavior.snapshots.title"), description: key!("rune.settings.behavior.snapshots.description"), default: true, keywords: "undo revert restore snapshot checkpoint" },
    Opt { target: "settings-behavior-compaction", path: &["compaction", "auto"], title: key!("rune.settings.behavior.compaction.title"), description: key!("rune.settings.behavior.compaction.description"), default: true, keywords: "compact summarize context window full" },
    Opt { target: "settings-behavior-compaction-background", path: &["compaction", "background"], title: key!("rune.settings.behavior.compactionBackground.title"), description: key!("rune.settings.behavior.compactionBackground.description"), default: true, keywords: "compact summary background tokens" },
    Opt { target: "settings-behavior-warming", path: &["warming"], title: key!("rune.settings.behavior.warming.title"), description: key!("rune.settings.behavior.warming.description"), default: false, keywords: "cache warm keep alive cost tokens" },
    Opt { target: "settings-behavior-memory", path: &["project_memory"], title: key!("rune.settings.behavior.memory.title"), description: key!("rune.settings.behavior.memory.description"), default: true, keywords: "memory remember progress done remaining todo continue switch model" },
];

const WORK: &[Opt] = &[
    Opt { target: "settings-behavior-lean", path: LEAN, title: key!("rune.settings.behavior.lean.title"), description: key!("rune.settings.behavior.lean.description"), default: true, keywords: "lean small simple minimal less code lazy ponytail" },
    Opt { target: "settings-behavior-formatter", path: &["formatter"], title: key!("rune.settings.behavior.formatter.title"), description: key!("rune.settings.behavior.formatter.description"), default: false, keywords: "format prettier style files" },
    Opt { target: "settings-behavior-automations", path: &["automations"], title: key!("rune.settings.behavior.automations.title"), description: key!("rune.settings.behavior.automations.description"), default: true, keywords: "schedule timer cron automation routine" },
];

const PERMISSIONS: &[Opt] = &[
    Opt { target: "settings-permission-edit", path: &["permissions", "edit"], title: key!("rune.settings.permission.edit.title"), description: key!("rune.settings.permission.edit.description"), default: true, keywords: "permission allow ask deny write change files" },
    Opt { target: "settings-permission-shell", path: &["permissions", "shell"], title: key!("rune.settings.permission.shell.title"), description: key!("rune.settings.permission.shell.description"), default: true, keywords: "permission allow ask deny terminal bash command run" },
    Opt { target: "settings-permission-external", path: &["permissions", "external_directory"], title: key!("rune.settings.permission.external.title"), description: key!("rune.settings.permission.external.description"), default: true, keywords: "permission allow ask deny outside folder external directory" },
    Opt { target: "settings-permission-webfetch", path: &["permissions", "webfetch"], title: key!("rune.settings.permission.webfetch.title"), description: key!("rune.settings.permission.webfetch.description"), default: true, keywords: "permission allow ask deny internet web page fetch" },
    Opt { target: "settings-permission-websearch", path: &["permissions", "websearch"], title: key!("rune.settings.permission.websearch.title"), description: key!("rune.settings.permission.websearch.description"), default: true, keywords: "permission allow ask deny internet web search" },
];

/// Every option, for settings search.
pub fn all() -> impl Iterator<Item = &'static Opt> {
    PERMISSIONS.iter().chain(CHATS).chain(WORK)
}

impl Opt {
    /// The action whose permission this is.
    fn action(&self) -> Option<&'static str> {
        match self.path {
            ["permissions", action] => Some(action),
            _ => None,
        }
    }

    fn unset(&self) -> Setting {
        match self.path {
            ["permissions", _] => Setting::Rule(Effect::Allow),
            LEAN => Setting::Lean(Lean::Full),
            _ => Setting::of(self.default),
        }
    }
}

/// What happens when the agent wants to do something.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Effect {
    Allow,
    Ask,
    Deny,
}

impl Effect {
    const ALL: [Self; 3] = [Self::Allow, Self::Ask, Self::Deny];

    fn name(self) -> &'static str {
        match self {
            Self::Allow => "allow",
            Self::Ask => "ask",
            Self::Deny => "deny",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Allow => t!("rune.settings.permission.allow"),
            Self::Ask => t!("rune.settings.permission.ask"),
            Self::Deny => t!("rune.settings.permission.deny"),
        }
    }

    fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|e| e.name() == name)
    }
}

/// How hard the agent looks for the smallest change that works.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Lean {
    Off,
    Lite,
    Full,
    Ultra,
}

impl Lean {
    const ALL: [Self; 4] = [Self::Off, Self::Lite, Self::Full, Self::Ultra];

    fn name(self) -> &'static str {
        match self {
            Self::Off => "off",
            Self::Lite => "lite",
            Self::Full => "full",
            Self::Ultra => "ultra",
        }
    }

    fn label(self) -> &'static str {
        match self {
            Self::Off => t!("rune.settings.behavior.lean.off"),
            Self::Lite => t!("rune.settings.behavior.lean.lite"),
            Self::Full => t!("rune.settings.behavior.lean.full"),
            Self::Ultra => t!("rune.settings.behavior.lean.ultra"),
        }
    }

    fn parse(name: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|level| level.name() == name)
    }
}

/// What the global config says of an option.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Setting {
    On,
    Off,
    /// Its own detailed settings, on, which a switch would throw away.
    Custom,
    Rule(Effect),
    Lean(Lean),
}

impl Setting {
    fn of(on: bool) -> Self {
        if on { Self::On } else { Self::Off }
    }
}

/// The options set in a server's global config, by [`Opt::target`]; the rest are at their default.
pub type Snapshot = HashMap<&'static str, Setting>;

/// Each server's options, once read.
#[derive(Default)]
pub struct State {
    pub servers: HashMap<ServerKey, Snapshot>,
}

/// The global documents of `GET /api/config`: those before its first directory, the last winning.
pub fn parse(bytes: &[u8]) -> Result<Option<Snapshot>, String> {
    let entries: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let Some(entries) = entries.as_array() else { return Ok(None) };
    let mut out = Snapshot::new();
    let global = entries.iter().take_while(|e| e["type"] != "directory").filter(|e| e["type"] == "document");
    for entry in global {
        // The last rule for a whole action wins, and one for every action covers them all.
        for rule in entry["info"]["permissions"].as_array().into_iter().flatten().filter(|r| r["resource"] == "*") {
            let Some(effect) = rule["effect"].as_str().and_then(Effect::parse) else { continue };
            for opt in PERMISSIONS.iter().filter(|o| rule["action"] == "*" || o.action() == rule["action"].as_str()) {
                out.insert(opt.target, Setting::Rule(effect));
            }
        }
        for opt in CHATS.iter().chain(WORK) {
            match opt.path.iter().fold(&entry["info"], |at, name| &at[*name]) {
                Value::Bool(on) => {
                    out.insert(opt.target, Setting::of(*on));
                }
                Value::String(name) if opt.path == LEAN => {
                    if let Some(level) = Lean::parse(name) {
                        out.insert(opt.target, Setting::Lean(level));
                    }
                }
                Value::Object(_) => {
                    out.insert(opt.target, Setting::Custom);
                }
                _ => {}
            }
        }
    }
    Ok(Some(out))
}

/// The `PATCH` body that sets `target`.
pub fn patch(target: &str, to: Setting) -> Value {
    let value = match to {
        Setting::Rule(effect) => json!(effect.name()),
        Setting::Lean(level) => json!(level.name()),
        Setting::On | Setting::Off | Setting::Custom => json!(to != Setting::Off),
    };
    all().find(|o| o.target == target).map_or_else(|| json!({}), |o| o.path.iter().rev().fold(value, |inner, name| json!({ *name: inner })))
}

pub fn load(host: &mut dyn SettingsHost) {
    let key = host.settings_pages().server.key.clone();
    host.spawn_job(SettingsJob::ForServer { server: key.clone(), request: SettingsRequest::LoadBehavior { key } });
}

fn current(s: &dyn SettingsHost, opt: &Opt) -> Setting {
    let pages = s.settings_pages();
    pages.behavior.servers.get(&pages.server.key).and_then(|x| x.get(opt.target)).copied().unwrap_or_else(|| opt.unset())
}

fn toggle(host: &mut dyn SettingsHost, opt: &'static Opt) {
    match current(host, opt) {
        Setting::On => set(host, opt, Setting::Off),
        Setting::Off => set(host, opt, Setting::On),
        Setting::Custom | Setting::Rule(_) | Setting::Lean(_) => {}
    }
}

fn set(host: &mut dyn SettingsHost, opt: &'static Opt, to: Setting) {
    if current(host, opt) == to {
        return;
    }
    let key = host.settings_pages().server.key.clone();
    let previous = host.settings_pages_mut().behavior.servers.entry(key.clone()).or_default().insert(opt.target, to);
    host.spawn_job(SettingsJob::ForServer {
        server: key.clone(),
        request: SettingsRequest::SetBehavior { key, target: opt.target, to, previous },
    });
}

/// Takes the config as it reads after a save, or puts the switch back.
pub(crate) fn apply_saved(host: &mut dyn SettingsHost, key: ServerKey, target: &'static str, to: Setting, previous: Option<Setting>, result: Result<Option<Snapshot>, WireError>) {
    let servers = &mut host.settings_pages_mut().behavior.servers;
    match result {
        Err(e) => {
            let options = servers.entry(key).or_default();
            match previous {
                Some(was) => options.insert(target, was),
                None => options.remove(target),
            };
            host.toast_failed_wire(t!("common.requestFailed").into(), &e);
        }
        Ok(Some(snapshot)) => {
            let saved = snapshot.get(target) == Some(&to);
            servers.insert(key, snapshot);
            if !saved {
                host.toast_fail(t!("common.requestFailed").into(), t!("rune.settings.behavior.unsupported").into());
            }
        }
        Ok(None) => {}
    }
}

fn card<H: SettingsHost + PopupHost + 'static>(s: &H, p: &Pal, key: &'static str, title: &str, options: &'static [Opt]) -> El {
    let rows = options
        .iter()
        .map(|opt| {
            let now = current(s, opt);
            let choice = match now {
                Setting::Rule(effect) => Some((Effect::ALL.iter().map(|e| (e.name().to_owned(), e.label().to_owned())).collect(), effect.name())),
                Setting::Lean(level) => Some((Lean::ALL.iter().map(|l| (l.name().to_owned(), l.label().to_owned())).collect(), level.name())),
                Setting::On | Setting::Off | Setting::Custom => None,
            };
            if let Some((choices, chosen)) = choice {
                let key = [opt.target, "-select"].concat();
                let control = select_cb(s, p, &key, I18N.text(opt.title), choices, chosen, move |host, id, _| {
                    let to = if opt.path == LEAN { Lean::parse(id).map(Setting::Lean) } else { Effect::parse(id).map(Setting::Rule) };
                    if let Some(to) = to {
                        set(host, opt, to);
                    }
                });
                return (opt.target, setting(p, opt.target, I18N.text(opt.title), I18N.text(opt.description), control));
            }
            let control = switch(p, &[opt.target, "-switch"].concat(), now != Setting::Off);
            let (control, about) = if now == Setting::Custom {
                (control.opacity(0.5).disabled(true), t!("rune.settings.behavior.custom"))
            } else {
                (control.on_press(move |s: &mut H| toggle(s, opt)), I18N.text(opt.description))
            };
            (opt.target, setting(p, opt.target, I18N.text(opt.title), about, control))
        })
        .collect();
    section(p, key, Some(title), list(p, "settings-behavior-list", super::rows(s, p, 20.0, rows)))
}

pub fn view<H: SettingsHost + PopupHost + 'static>(s: &H, p: &Pal) -> El {
    let body = col()
        .w_full()
        .gap(32.0)
        .child(card(s, p, "settings-behavior-permissions", t!("rune.settings.permission.section"), PERMISSIONS))
        .child(card(s, p, "settings-behavior-chats", t!("rune.settings.behavior.section.chats"), CHATS))
        .child(card(s, p, "settings-behavior-work", t!("rune.settings.behavior.section.work"), WORK));
    page(p, "settings-behavior-page", header(p, t!("rune.settings.behavior.title"), t!("rune.settings.behavior.description")), body)
}
