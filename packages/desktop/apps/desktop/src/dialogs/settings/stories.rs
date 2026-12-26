//! The storybook's Settings > Page story: the whole screen with its Back to app button. B presses
//! the button (it closes the page in the real app), R replays. And a scene per page
//! (`--scene settings-<page>`), plus settings search and a shortcut being recorded.

use rune::{El, Tx, col};

use super::pages::Page;
use crate::App;
use crate::settings::new_navigation::{NavMode, SidebarSort};
use crate::palette::Pal;
use crate::stories::{Trigger, replay};

pub const KEYS: &[Trigger] = &[
    replay(|_, _| {}),
    Trigger { key: 'b', label: "Press Back to app", run: |s, tx| { tx.instant(); s.close_settings() } },
];

fn view(s: &App, p: &Pal) -> El {
    col().key("settings-story").w(1056.0).h(640.0).fill(p.bg_base).child(crate::settings::page(s, p, (1056.0, 640.0)))
}

/// Settings › Layout over the whole window, at rest in top tabs: S, T and L switch to the Sidebar
/// sorted by Manual (side tabs), top tabs and the Sidebar sorted by Recent, and each tab flies between the titlebar and the sidebar under the page.
pub const LAYOUT_KEYS: &[Trigger] = &[
    replay(|s, _| {
        crate::open_scene(s);
        s.finish_stream();
        s.settings.new_navigation.mode = NavMode::Tabs;
        *s.layout = crate::layout_state::Shell::at_rest(s.settings.effective_tab_layout());
        s.open_settings();
    }),
    Trigger { key: 's', label: "Side tabs", run: |s, tx| pick_layout(s, NavMode::Sessions, SidebarSort::Manual, tx) },
    Trigger { key: 't', label: "Top tabs", run: |s, tx| pick_layout(s, NavMode::Tabs, SidebarSort::Recent, tx) },
    Trigger { key: 'l', label: "Sidebar", run: |s, tx| pick_layout(s, NavMode::Sessions, SidebarSort::Recent, tx) },
];

fn pick_layout(s: &mut App, mode: NavMode, sort: SidebarSort, tx: &mut Tx) {
    s.change_settings(|x| {
        x.new_navigation.mode = mode;
        x.new_navigation.sidebar_sort = sort;
    });
    s.sync_tab_layout(tx);
}

rune_register::register!(crate::stories::STORY_LIST: crate::stories::Story = [
    crate::stories::Story { path: "Settings/Page", scene: |s| crate::stories::stage(s, view), knobs: &[], keys: KEYS, variants: &[] },
    crate::stories::Story { path: "Settings/Layout switch", scene: |_| {}, knobs: &[], keys: LAYOUT_KEYS, variants: &[] },
]);

fn providers_with_accounts(s: &mut App) {
    use crate::connect::catalog::ProviderInfo;
    use hittab_kit::integration::{Connection, Integration};
    let account = |id: &str, label: &str| Connection { credential: true, id: id.into(), label: label.into(), method: "oauth".into(), status: None, identity: None };
    let integration = |id: &str, name: &str, connections| Integration { id: id.into(), name: name.into(), connections, ..Default::default() };
    let provider = |id: &str, name: &str, via: Option<&str>| ProviderInfo { id: id.into(), name: name.into(), integration: via.map(str::to_owned) };
    s.seed_catalogs(
        vec![
            integration("hittab", "HitTab", vec![account("cred-console", "Acme")]),
            integration("anthropic", "Anthropic", vec![account("cred-claude-work", "Work"), account("cred-claude-home", "Personal")]),
        ],
        vec![
            provider("hittab", "HitTab Zen", None),
            provider("hittab-go", "HitTab Go", Some("hittab")),
            provider("console-acme", "Acme", Some("hittab")),
            provider("anthropic", "Anthropic", None),
        ],
    );
}

fn mcp_with_credential(s: &mut App) -> String {
    use hittab_kit::integration::{Connection, Integration, McpServer, McpStatus, Method, MethodKind};
    use hittab_kit::servers::ServerKey;
    plugins(s, super::pages::ExtensionsTab::Mcps);
    let integration = Integration {
        id: "mcp_test".into(),
        name: "Test MCP".into(),
        methods: vec![Method { kind: MethodKind::Oauth, id: Some("mcp_test".into()), label: Some("Test MCP".into()), form: vec![] }],
        connections: vec![Connection { credential: true, id: "cred-mcp".into(), label: "Personal".into(), method: "oauth".into(), status: None, identity: None }],
        source: Some("mcp".into()),
        ..Default::default()
    };
    s.seed_catalogs(vec![integration], vec![]);
    let dir = hittab_feature_settings::SettingsHost::active_session_directory(s).unwrap_or_default();
    for key in [String::new(), dir.clone()] {
        hittab_feature_mcp::McpHost::mcp_mut(s).insert_list(
            &ServerKey::sidecar(),
            key,
            vec![McpServer { name: "test".into(), status: McpStatus::Connected, integration: Some("mcp_test".into()) }],
            &mut rune::Tx::default(),
        );
    }
    dir
}

const OWN_PROVIDERS: &[u8] = br#"[{"type":"document","info":{"providers":{
    "acme-gateway":{"name":"Acme gateway","package":"@hittab/ai/providers/openai-compatible","settings":{"baseURL":"https://ai.acme.example/v1"},"discovery":{"format":"openai"}},
    "ollama-local":{"name":"Ollama","package":"@hittab/ai/providers/openai-compatible","settings":{"baseURL":"http://localhost:11434/v1"},"models":{"llama3":{},"qwen3":{}}}
}}}]"#;

const OWN_TOOLS: &[u8] = br#"[{"type":"document","info":{"mcp":{"servers":{
    "memory":{"type":"local","command":["npx","-y","@modelcontextprotocol/server-memory"],"environment":{"MEMORY_FILE":"C:/My notes/memory.json"}},
    "docs":{"type":"remote","url":"https://mcp.acme.example/mcp"}
}},"plugins":["acme-hittab-plugin"]}}]"#;

const ADDON: &[u8] = br#"{"id":"acme--tools","name":"Acme Tools","description":"Draw charts and look up orders.","url":"https://github.com/acme/tools","commit":"0123456789abcdef0123456789abcdef01234567","license":"MIT","skills":[{"name":"charts"},{"name":"orders"}],"servers":[{"name":"acme","type":"local","target":"npx -y acme-mcp"}],"unused":["hooks"]}"#;

/// The Plugins page on `tab`.
fn plugins(s: &mut App, tab: super::pages::ExtensionsTab) {
    on(s, Page::Extensions);
    s.kernel.slots.get_mut(&super::SETTINGS_PAGES).tab = tab;
}

/// Canva connected, and Notion waiting for its sign-in.
fn with_tools(s: &mut App) {
    use hittab_kit::integration::{McpServer, McpStatus};
    let server = |name: &str, status| McpServer { name: name.into(), status, integration: Some(format!("mcp_{name}")) };
    hittab_feature_mcp::McpHost::mcp_mut(s).insert_list(
        &hittab_kit::servers::ServerKey::sidecar(),
        String::new(),
        vec![server("canva", McpStatus::Connected), server("notion", McpStatus::NeedsAuth(String::new()))],
        &mut rune::Tx::default(),
    );
}

/// The open session behind Settings, on `page`.
fn on(s: &mut App, page: Page) {
    crate::open_scene(s);
    s.finish_stream();
    s.open_settings_at(page);
}

// Settings with the sidebar hidden, and each page.
rune_register::register!(crate::scenes::SCENE_LIST: crate::scenes::Scene = [
    ("settings-sidebar-closed", |s| {
        crate::open_scene(s);
        s.finish_stream();
        crate::scenes::side_tabs(s);
        *s.sidebar_open = false;
        s.open_settings();
    }),
    ("settings-providers", |s| on(s, Page::Providers)),
    ("settings-own-providers", |s| {
        on(s, Page::Providers);
        super::pages::own_providers::seed(s, OWN_PROVIDERS);
    }),
    ("settings-own-providers-form", |s| {
        on(s, Page::Providers);
        super::pages::own_providers::add(s, &mut rune::Tx::default());
    }),
    ("settings-plugins", |s| {
        with_tools(s);
        plugins(s, super::pages::ExtensionsTab::Discover);
    }),
    ("settings-plugins-found", |s| {
        plugins(s, super::pages::ExtensionsTab::Discover);
        super::pages::addons::seed(s, ADDON);
    }),
    // The sidebar's Plugins with two tools under it, and the composer's + menu open.
    ("composer-add-menu", |s| {
        crate::open_scene(s);
        s.finish_stream();
        with_tools(s);
        s.open_add_menu(&mut rune::Tx::default());
    }),
    ("settings-own-tools", |s| {
        plugins(s, super::pages::ExtensionsTab::Mcps);
        super::pages::own_tools::seed(s, OWN_TOOLS);
    }),
    ("settings-own-tools-form", |s| {
        plugins(s, super::pages::ExtensionsTab::Mcps);
        super::pages::own_tools::add(s, super::pages::own_tools::Kind::Command, &mut rune::Tx::default());
    }),
    // Providers with the Console signed in (Zen, Go and a workspace share its account) and
    // Anthropic on two accounts: each row has its own account menu.
    ("settings-providers-accounts", |s| {
        on(s, Page::Providers);
        providers_with_accounts(s);
    }),
    ("settings-models", |s| on(s, Page::Models)),
    ("settings-behavior", |s| on(s, Page::Behavior)),
    ("settings-roles", |s| {
        s.settings.model_roles = Some(true);
        on(s, Page::Roles);
    }),
    ("settings-extensions", |s| on(s, Page::Extensions)),
    // Extensions > Plugins matching official `app-dialog-settings--plugins` story (#64511).
    ("settings-extensions-plugins", |s| {
        use hittab_kit::model::{PluginFeatures, PluginInfo, PluginSource, PluginState};
        on(s, Page::Extensions);
        let sp = s.kernel.slots.get_mut(&super::SETTINGS_PAGES);
        sp.tab = super::pages::ExtensionsTab::Plugins;
        let pkg = |id: &str, target: &str, outdated: bool| PluginInfo {
            id: Some(id.into()),
            source: PluginSource::Package { target: target.into(), version: None, outdated, updating: false },
            features: PluginFeatures { server: true, ..Default::default() },
            state: PluginState::Active,
        };
        sp.extensions.plugins = Some(Ok(vec![
            pkg("wakatime", "hittab-wakatime@latest", true),
            pkg("notifier", "hittab-notifier@latest", true),
            pkg("review", "hittab-review@latest", false),
        ]));
    }),
    ("settings-projects", |s| on(s, Page::Projects)),
    ("settings-worktrees", |s| on(s, Page::Worktrees)),
    ("settings-preferences", |s| on(s, Page::General)),
    // Preferences with new sessions in a new worktree of the current project.
    ("settings-new-session-worktree", |s| {
        on(s, Page::General);
        s.settings.worktree = crate::settings::Worktree::New;
    }),
    // Preferences with new sessions in the server's default directory, as it reported it.
    ("settings-new-session-directory", |s| {
        on(s, Page::General);
        s.settings.start_in = crate::settings::StartIn::Directory;
        crate::start_location::seed_for_story(s, "/home/me".into());
    }),
    ("settings-appearance", |s| on(s, Page::Appearance)),
    // Appearance with Renderer changed to CPU (shows the inline "Restart to apply" button).
    ("settings-appearance-renderer-cpu", |s| {
        on(s, Page::Appearance);
        s.settings.renderer = crate::settings::Renderer::Cpu;
    }),
    // Appearance with Renderer changed to GPU (shows the inline "Restart to apply" button).
    ("settings-appearance-renderer-gpu", |s| {
        on(s, Page::Appearance);
        s.settings.renderer = crate::settings::Renderer::Gpu;
    }),
    ("settings-notifications", |s| on(s, Page::Notifications)),
    ("settings-telegram", |s| {
        on(s, Page::Telegram);
        super::pages::telegram::seed(s, super::pages::telegram::Info::Waiting { url: "https://t.me/example_bot?start=7Qm2cT9xLw4vBz8K".into() });
    }),
    ("settings-telegram-off", |s| {
        on(s, Page::Telegram);
        super::pages::telegram::seed(s, super::pages::telegram::Info::Off);
    }),
    ("settings-telegram-linked", |s| {
        on(s, Page::Telegram);
        super::pages::telegram::seed(s, super::pages::telegram::Info::Linked { person: "Sam Lee".into(), computer: "STUDIO-PC".into(), problem: None });
    }),
    ("settings-shortcuts", |s| on(s, Page::Shortcuts)),
    ("settings-pairing", |s| on(s, Page::Plugin("pairing.pairing".into()))),
    ("settings-server", |s| on(s, Page::Servers)),
    ("settings-experimental", |s| on(s, Page::Experimental)),
    ("settings-about", |s| on(s, Page::About)),
    ("settings-founders", |s| on(s, Page::Founders)),
    // Settings search for "notif": its results in the rail, Preferences beside them.
    ("settings-search", |s| {
        on(s, Page::General);
        let sp = s.kernel.slots.get_mut(&super::SETTINGS_PAGES);
        sp.find.query = rune::TextEdit::new("notif");
        sp.find.query.focused = true;
    }),
    // A result opened: Appearance with its Theme row lit, the results still in the rail.
    ("settings-search-opened", |s| {
        on(s, Page::General);
        s.kernel.slots.get_mut(&super::SETTINGS_PAGES).find.query = rune::TextEdit::new("theme");
        let hit = crate::settings::search::rank("theme", crate::settings::search::index(s)).into_iter().find(|e| e.target.as_deref() == Some("settings-theme"));
        if let Some(e) = hit {
            crate::settings::search::open(s, &e, &mut rune::Tx::default());
        }
    }),
    // Shortcuts recording Auto-accept permissions' chord.
    ("settings-shortcut-recording", |s| {
        on(s, Page::Shortcuts);
        s.kernel.slots.get_mut(&super::SETTINGS_PAGES).shortcuts.capture = crate::settings::pages::shortcuts::Capture::Recording { id: "permissions.autoaccept".into(), prefix: Vec::new() };
    }),
    // An OAuth MCP with a stored credential: the row's ⋯ menu offers Sign out.
    ("mcp-auth", |s| { mcp_with_credential(s); }),
    ("mcp-options", |s| {
        let dir = mcp_with_credential(s);
        hittab_feature_mcp::view::open_options(s, &hittab_kit::servers::ServerKey::sidecar(), &dir, "test", &mut rune::Tx::default());
    }),
    ("mcp-sign-out", |s| {
        let dir = mcp_with_credential(s);
        hittab_feature_mcp::prompt_sign_out(s, hittab_kit::servers::ServerKey::sidecar(), &dir, "test", &mut rune::Tx::default());
    }),
    // Providers disconnect confirmation dialog.
    ("provider-disconnect", |s| {
        s.open_settings_at(Page::Providers);
        super::pages::providers::step_accounts(
            s,
            super::pages::providers::Event::Ask(super::pages::providers::Removal::Provider {
                id: "anthropic".into(),
                name: "Anthropic".into(),
                description: hittab_i18n::t!("settings.providers.disconnect.description").into(),
            }),
            &mut rune::Tx::default(),
        );
    }),
]);
