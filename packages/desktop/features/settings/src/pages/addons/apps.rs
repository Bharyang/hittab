//! Services with an MCP server of their own that signs people in from the browser, so connecting
//! one takes a click and no keys. `id` is the server's name in the config.

use hittab_i18n::t;

pub struct App {
    pub id: &'static str,
    pub name: &'static str,
    pub url: &'static str,
}

const fn app(id: &'static str, name: &'static str, url: &'static str) -> App {
    App { id, name, url }
}

pub const APPS: [App; 23] = [
    app("canva", "Canva", "https://mcp.canva.com/mcp"),
    app("notion", "Notion", "https://mcp.notion.com/mcp"),
    app("linear", "Linear", "https://mcp.linear.app/mcp"),
    app("atlassian", "Jira and Confluence", "https://mcp.atlassian.com/v1/mcp"),
    app("monday", "Monday", "https://mcp.monday.com/mcp"),
    app("clickup", "ClickUp", "https://mcp.clickup.com/mcp"),
    app("airtable", "Airtable", "https://mcp.airtable.com/mcp"),
    app("miro", "Miro", "https://mcp.miro.com/"),
    app("gamma", "Gamma", "https://mcp.gamma.app/mcp"),
    app("heygen", "HeyGen", "https://mcp.heygen.com/mcp/v1/"),
    app("webflow", "Webflow", "https://mcp.webflow.com/mcp"),
    app("wix", "Wix", "https://mcp.wix.com/mcp"),
    app("stripe", "Stripe", "https://mcp.stripe.com"),
    app("paypal", "PayPal", "https://mcp.paypal.com/mcp"),
    app("intercom", "Intercom", "https://mcp.intercom.com/mcp"),
    app("supabase", "Supabase", "https://mcp.supabase.com/mcp"),
    app("neon", "Neon", "https://mcp.neon.tech/mcp"),
    app("sentry", "Sentry", "https://mcp.sentry.dev/mcp"),
    app("hugging-face", "Hugging Face", "https://huggingface.co/mcp"),
    app("context7", "Context7", "https://mcp.context7.com/mcp"),
    app("deepwiki", "DeepWiki", "https://mcp.deepwiki.com/mcp"),
    app("cloudflare-docs", "Cloudflare docs", "https://docs.mcp.cloudflare.com/mcp"),
    app("microsoft-learn", "Microsoft Learn", "https://learn.microsoft.com/api/mcp"),
];

impl App {
    pub fn about(&self) -> &'static str {
        match self.id {
            "canva" => t!("rune.plugins.app.canva"),
            "notion" => t!("rune.plugins.app.notion"),
            "linear" => t!("rune.plugins.app.linear"),
            "atlassian" => t!("rune.plugins.app.atlassian"),
            "monday" => t!("rune.plugins.app.monday"),
            "clickup" => t!("rune.plugins.app.clickup"),
            "airtable" => t!("rune.plugins.app.airtable"),
            "miro" => t!("rune.plugins.app.miro"),
            "gamma" => t!("rune.plugins.app.gamma"),
            "heygen" => t!("rune.plugins.app.heygen"),
            "webflow" => t!("rune.plugins.app.webflow"),
            "wix" => t!("rune.plugins.app.wix"),
            "stripe" => t!("rune.plugins.app.stripe"),
            "paypal" => t!("rune.plugins.app.paypal"),
            "intercom" => t!("rune.plugins.app.intercom"),
            "supabase" => t!("rune.plugins.app.supabase"),
            "neon" => t!("rune.plugins.app.neon"),
            "sentry" => t!("rune.plugins.app.sentry"),
            "hugging-face" => t!("rune.plugins.app.huggingFace"),
            "context7" => t!("rune.plugins.app.context7"),
            "deepwiki" => t!("rune.plugins.app.deepwiki"),
            "cloudflare-docs" => t!("rune.plugins.app.cloudflareDocs"),
            _ => t!("rune.plugins.app.microsoftLearn"),
        }
    }
}

/// What to call the server named `name`: a known service's own name.
pub fn title(name: &str) -> &str {
    APPS.iter().find(|x| x.id == name).map_or(name, |x| x.name)
}
