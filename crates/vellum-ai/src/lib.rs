pub mod client;
pub mod providers;

pub use client::{
    AiClient, ChatMessage, ChatRequest, ChatResponse, ConnectionTestResult, InlineAiRequest,
    RagCitation,
};
pub use providers::{
    default_starter_profiles, is_masked_api_key, mask_api_key, normalize_chat_endpoint,
    normalize_models_endpoint, AiConfigStore, AiError, AiResult, AiSettings, ProviderProfile,
    ProviderProtocol,
};
