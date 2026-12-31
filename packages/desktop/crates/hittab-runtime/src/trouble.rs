//! Why the AI didn't answer, in everyday words. The provider's own message is for whoever wants to
//! look it up.

use hittab_i18n::t;
use hittab_kit::model::Trouble;

/// What to tell a person, or `None` where the message says it best.
pub fn words(trouble: Trouble) -> Option<&'static str> {
    Some(match trouble {
        Trouble::Other | Trouble::UsedUp | Trouble::Told => return None,
        Trouble::Offline => t!("rune.trouble.offline"),
        Trouble::Silent => t!("rune.trouble.silent"),
        Trouble::Lost => t!("rune.trouble.lost"),
        Trouble::Certificate => t!("rune.trouble.certificate"),
        Trouble::Key => t!("rune.trouble.key"),
        Trouble::Credit => t!("rune.trouble.credit"),
        Trouble::Busy => t!("rune.trouble.busy"),
        Trouble::Provider => t!("rune.trouble.provider"),
        Trouble::Refused => t!("rune.trouble.refused"),
        Trouble::Request => t!("rune.trouble.request"),
        Trouble::Answer => t!("rune.trouble.answer"),
        Trouble::NoModel => t!("rune.trouble.noModel"),
        Trouble::GoneModel => t!("rune.trouble.goneModel"),
        Trouble::Setup => t!("rune.trouble.setup"),
        Trouble::TooLong => t!("rune.trouble.tooLong"),
    })
}

/// Whether another AI could answer now: none can without the internet or a safe way to it.
pub fn another_helps(trouble: Trouble) -> bool {
    !matches!(trouble, Trouble::Offline | Trouble::Certificate)
}
