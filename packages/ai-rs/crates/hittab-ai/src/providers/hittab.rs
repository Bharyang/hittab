//! HitTab Zen / Go inference provider ([`HitTab`]).

use crate::protocols::{anthropic_messages, openai_chat};
#[cfg(feature = "google")]
use crate::protocols::{gemini, google_interactions};
use crate::provider::{AuthSource, Provider};

pub(crate) const DEFAULT_CHAT_BASE_URL: &str = "https://hittab.com/inference/openai/v1";
pub(crate) const DEFAULT_MESSAGES_BASE_URL: &str = "https://hittab.com/inference/anthropic/v1";
pub(crate) const DEFAULT_GOOGLE_BASE_URL: &str = "https://hittab.com/inference/google/v1beta";
pub(crate) const DEFAULT_XAI_BASE_URL: &str = "https://hittab.com/inference/xai/v1";
pub(crate) const DEFAULT_MINIMAX_VIDEO_BASE_URL: &str = "https://hittab.com/inference/minimax";
pub(crate) const DEFAULT_SYSTEM_ONE_BASE_URL: &str = "https://hittab.com/inference/systemone/v1";

define_provider_handle! {
    /// Typed HitTab Zen / Go inference provider handle.
    pub struct HitTab;
}
impl_provider_default_from_env!(HitTab);
impl_provider_language!(HitTab);
impl_provider_named_api!(
    HitTab,
    chat,
    crate::api::ApiKind::Language,
    "chat-completions",
    "Build an HitTab Chat Completions model."
);
impl_provider_named_api!(
    HitTab,
    messages,
    crate::api::ApiKind::Language,
    "messages",
    "Build an HitTab Anthropic Messages model."
);
impl_provider_named_api!(
    HitTab,
    responses,
    crate::api::ApiKind::Language,
    "responses",
    "Build an HitTab OpenAI Responses model.",
    cfg = "openai-responses"
);
impl_provider_named_api!(
    HitTab,
    gemini,
    crate::api::ApiKind::Language,
    "generate-content",
    "Build an HitTab Gemini GenerateContent model.",
    cfg = "google"
);
impl_provider_named_api!(
    HitTab,
    interactions,
    crate::api::ApiKind::Language,
    "interactions",
    "Build an HitTab Google Interactions model.",
    cfg = "google"
);
impl_provider_image!(HitTab);
impl_provider_video!(HitTab);
impl_provider_embedding!(HitTab);
impl_provider_decision!(HitTab);
impl_provider_transcription!(HitTab);
impl_provider_speech!(HitTab);

impl HitTab {
    /// Build the HitTab provider reading `HITTAB_API_KEY` lazily on each request.
    pub fn from_env() -> Self {
        let mut builder = Provider::builder("hittab")
            .auth(AuthSource::bearer_env(["HITTAB_API_KEY"]))
            .api(openai_chat::api().with(|o| {
                o.base_url = Some(DEFAULT_CHAT_BASE_URL.to_owned());
            }))
            .api(anthropic_messages::api().with(|o| {
                o.base_url = Some(DEFAULT_MESSAGES_BASE_URL.to_owned());
                o.auth = Some(AuthSource::header_env("x-api-key", ["HITTAB_API_KEY"]));
                o.metadata_key = Some("anthropic".to_owned());
            }));
        #[cfg(feature = "google")]
        {
            builder = builder
                .api(gemini::api().with(|o| {
                    o.base_url = Some(DEFAULT_GOOGLE_BASE_URL.to_owned());
                    o.auth = Some(AuthSource::header_env(
                        "x-goog-api-key",
                        ["HITTAB_API_KEY"],
                    ));
                    o.metadata_key = Some("google".to_owned());
                }))
                .api(google_interactions::api().with(|o| {
                    o.base_url = Some(DEFAULT_GOOGLE_BASE_URL.to_owned());
                    o.auth = Some(AuthSource::header_env(
                        "x-goog-api-key",
                        ["HITTAB_API_KEY"],
                    ));
                    o.metadata_key = Some("google".to_owned());
                }));
        }
        #[cfg(feature = "openai-responses")]
        {
            builder = builder.api(crate::protocols::openai_responses::api().with(|o| {
                o.base_url = Some(DEFAULT_CHAT_BASE_URL.to_owned());
                o.metadata_key = Some("openai".to_owned());
                o.native_defaults_fn = Some(std::sync::Arc::new(
                    crate::protocols::shared::openai_responses_default_options,
                ));
            }));
        }
        #[cfg(feature = "embedding")]
        {
            builder = builder.api(crate::protocols::openai_embeddings::api().with(|o| {
                o.base_url = Some(DEFAULT_CHAT_BASE_URL.to_owned());
            }));
        }
        #[cfg(feature = "decision")]
        {
            builder = builder
                .api(crate::protocols::system_one::api().with(|o| {
                    o.base_url = Some(DEFAULT_SYSTEM_ONE_BASE_URL.to_owned());
                    o.headers
                        .insert("typesafe-danger-zone-images".into(), "true".into());
                }))
                .api(crate::protocols::openai_decisions::api().with(|o| {
                    o.base_url = Some(DEFAULT_CHAT_BASE_URL.to_owned());
                }));
        }
        #[cfg(feature = "transcription")]
        {
            builder = builder.api(crate::protocols::openai_transcription::api().with(|o| {
                o.base_url = Some(DEFAULT_CHAT_BASE_URL.to_owned());
            }));
        }
        // Every speech model, whoever makes it, speaks OpenAI's speech API at HitTab's inference, which also takes a
        // `language` that OpenAI's own rejects.
        #[cfg(feature = "speech")]
        {
            builder = builder.api(
                crate::protocols::openai_speech::api_with_language().with(|o| {
                    o.base_url = Some(DEFAULT_CHAT_BASE_URL.to_owned());
                }),
            );
        }
        #[cfg(feature = "image")]
        {
            builder = builder
                .api(crate::protocols::openai_images::api().with(|o| {
                    o.base_url = Some(DEFAULT_CHAT_BASE_URL.to_owned());
                }))
                .api(crate::protocols::google_images::api().with(|o| {
                    o.base_url = Some(DEFAULT_GOOGLE_BASE_URL.to_owned());
                    o.auth = Some(AuthSource::header_env(
                        "x-goog-api-key",
                        ["HITTAB_API_KEY"],
                    ));
                }))
                .api(
                    crate::protocols::google_interactions_images::api().with(|o| {
                        o.base_url = Some(DEFAULT_GOOGLE_BASE_URL.to_owned());
                        o.auth = Some(AuthSource::header_env(
                            "x-goog-api-key",
                            ["HITTAB_API_KEY"],
                        ));
                        o.metadata_key = Some("google".to_owned());
                    }),
                )
                .api(crate::protocols::xai_images::api().with(|o| {
                    o.base_url = Some(DEFAULT_XAI_BASE_URL.to_owned());
                }));
        }
        #[cfg(feature = "video")]
        {
            builder = builder
                .api(
                    crate::protocols::google_interactions_video::api().with(|o| {
                        o.base_url = Some(DEFAULT_GOOGLE_BASE_URL.to_owned());
                        o.auth = Some(AuthSource::header_env(
                            "x-goog-api-key",
                            ["HITTAB_API_KEY"],
                        ));
                    }),
                )
                .api(crate::protocols::xai_video::api().with(|o| {
                    o.base_url = Some(DEFAULT_XAI_BASE_URL.to_owned());
                }))
                .api(crate::protocols::minimax_video::api().with(|o| {
                    o.base_url = Some(DEFAULT_MINIMAX_VIDEO_BASE_URL.to_owned());
                }));
        }
        #[cfg(feature = "catalog")]
        {
            builder = builder.catalog(crate::catalog::hittab().clone());
        }
        Self::from_provider(builder.build_builtin())
    }
}
