use directories::ProjectDirs;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Error)]
pub enum AiError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("HTTP error: {0}")]
    Http(#[from] reqwest::Error),

    #[error("Provider error: {0}")]
    Provider(String),

    #[error("AI plugin is disabled or no active provider configured")]
    NotConfigured,
}

pub type AiResult<T> = Result<T, AiError>;

/// Wire protocol spoken by the target official endpoint, relay station (中转站), or local server.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ProviderProtocol {
    OpenaiCompatible,
    OpenaiResponses,
    Anthropic,
    Gemini,
    Ollama,
}

impl Default for ProviderProtocol {
    fn default() -> Self {
        Self::OpenaiCompatible
    }
}

/// One saved API provider profile — works identically for official keys (官 Key),
/// third-party relay stations (OneAPI / NewAPI / OpenRouter / SiliconFlow / custom relay),
/// and local Ollama / LM Studio instances.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProviderProfile {
    pub id: String,
    pub name: String,
    /// Preset tag: "openai" | "anthropic" | "gemini" | "deepseek" | "moonshot" | "zhipu"
    /// | "qwen" | "openrouter" | "siliconflow" | "relay" | "ollama" | "lmstudio" | "custom"
    pub preset: String,
    #[serde(default)]
    pub protocol: ProviderProtocol,
    pub base_url: String,
    #[serde(default)]
    pub api_key: String,
    pub default_model: String,
    #[serde(default)]
    pub models: Vec<String>,
    #[serde(default)]
    pub custom_headers: HashMap<String, String>,
    #[serde(default)]
    pub proxy_url: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AiSettings {
    /// Core plugin master switch (when false, AI UI hides cleanly)
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub profiles: Vec<ProviderProfile>,
    #[serde(default)]
    pub active_chat_profile_id: Option<String>,
    #[serde(default)]
    pub active_inline_profile_id: Option<String>,
    #[serde(default = "default_rag_top_k")]
    pub rag_top_k: usize,
    #[serde(default = "default_temp")]
    pub temperature: f32,
    #[serde(default = "default_sys_prompt")]
    pub system_prompt: String,
}

fn default_rag_top_k() -> usize {
    5
}
fn default_temp() -> f32 {
    0.7
}
fn default_sys_prompt() -> String {
    "你是 Vellum 个人知识库 AI 助手。回答时请清晰简洁；若参考了知识库片段，请在文中用 [[笔记标题]] 标明出处。".to_string()
}

impl Default for AiSettings {
    fn default() -> Self {
        let presets = default_starter_profiles();
        let first_id = presets.first().map(|p| p.id.clone());
        Self {
            enabled: true,
            profiles: presets,
            active_chat_profile_id: first_id.clone(),
            active_inline_profile_id: first_id,
            rag_top_k: 5,
            temperature: 0.7,
            system_prompt: default_sys_prompt(),
        }
    }
}

/// Starter presets covering Official Keys, Relay Stations (中转站), and Local Ollama.
pub fn default_starter_profiles() -> Vec<ProviderProfile> {
    vec![
        ProviderProfile {
            id: "preset-relay".into(),
            name: "自定义 API".into(),
            preset: "relay".into(),
            protocol: ProviderProtocol::OpenaiCompatible,
            base_url: "https://api.openai.com/v1".into(),
            api_key: String::new(),
            default_model: "gpt-4o-mini".into(),
            models: vec![
                "gpt-4o-mini".into(),
                "gpt-4o".into(),
                "claude-3-7-sonnet-20250219".into(),
                "gemini-2.5-pro".into(),
                "deepseek-chat".into(),
            ],
            custom_headers: HashMap::new(),
            proxy_url: None,
            enabled: true,
        },
        ProviderProfile {
            id: "preset-openai".into(),
            name: "OpenAI 官方 (官 Key)".into(),
            preset: "openai".into(),
            protocol: ProviderProtocol::OpenaiCompatible,
            base_url: "https://api.openai.com/v1".into(),
            api_key: String::new(),
            default_model: "gpt-4o-mini".into(),
            models: vec!["gpt-4o-mini".into(), "gpt-4o".into(), "o3-mini".into()],
            custom_headers: HashMap::new(),
            proxy_url: None,
            enabled: true,
        },
        ProviderProfile {
            id: "preset-anthropic".into(),
            name: "Anthropic Claude 官方 (官 Key)".into(),
            preset: "anthropic".into(),
            protocol: ProviderProtocol::Anthropic,
            base_url: "https://api.anthropic.com".into(),
            api_key: String::new(),
            default_model: "claude-3-7-sonnet-20250219".into(),
            models: vec![
                "claude-3-7-sonnet-20250219".into(),
                "claude-3-5-haiku-20241022".into(),
            ],
            custom_headers: HashMap::new(),
            proxy_url: None,
            enabled: true,
        },
        ProviderProfile {
            id: "preset-gemini".into(),
            name: "Google Gemini 官方 (官 Key)".into(),
            preset: "gemini".into(),
            protocol: ProviderProtocol::Gemini,
            base_url: "https://generativelanguage.googleapis.com".into(),
            api_key: String::new(),
            default_model: "gemini-2.5-flash".into(),
            models: vec!["gemini-2.5-flash".into(), "gemini-2.5-pro".into()],
            custom_headers: HashMap::new(),
            proxy_url: None,
            enabled: true,
        },
        ProviderProfile {
            id: "preset-deepseek".into(),
            name: "DeepSeek 官方".into(),
            preset: "deepseek".into(),
            protocol: ProviderProtocol::OpenaiCompatible,
            base_url: "https://api.deepseek.com/v1".into(),
            api_key: String::new(),
            default_model: "deepseek-chat".into(),
            models: vec!["deepseek-chat".into(), "deepseek-reasoner".into()],
            custom_headers: HashMap::new(),
            proxy_url: None,
            enabled: true,
        },
        ProviderProfile {
            id: "preset-ollama".into(),
            name: "本地 Ollama (离线隐私)".into(),
            preset: "ollama".into(),
            protocol: ProviderProtocol::Ollama,
            base_url: "http://127.0.0.1:11434".into(),
            api_key: String::new(),
            default_model: "qwen2.5:7b".into(),
            models: vec!["qwen2.5:7b".into(), "llama3.1:8b".into(), "deepseek-r1:8b".into()],
            custom_headers: HashMap::new(),
            proxy_url: None,
            enabled: true,
        },
    ]
}

pub const API_KEY_MASK_MARKER: &str = "••••";

pub fn is_masked_api_key(val: &str) -> bool {
    val.contains(API_KEY_MASK_MARKER)
}

pub fn mask_api_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if is_masked_api_key(trimmed) {
        return trimmed.to_string();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return format!("{API_KEY_MASK_MARKER}{API_KEY_MASK_MARKER}");
    }
    let prefix: String = chars[..4].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}{API_KEY_MASK_MARKER}{suffix}")
}

fn is_sensitive_header_name(name: &str) -> bool {
    let lower = name.trim().to_ascii_lowercase();
    [
        "auth",
        "key",
        "token",
        "secret",
        "cookie",
        "password",
        "credential",
        "bearer",
    ]
    .iter()
    .any(|kw| lower.contains(kw))
}

fn mask_proxy_url(proxy: &Option<String>) -> Option<String> {
    let Some(raw) = proxy.as_deref().map(str::trim).filter(|s| !s.is_empty()) else {
        return proxy.clone();
    };
    if let Some((scheme, rest)) = raw.split_once("://") {
        let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
        let authority = &rest[..authority_end];
        if let Some((_, host_part)) = authority.rsplit_once('@') {
            return Some(format!(
                "{scheme}://{API_KEY_MASK_MARKER}@{host_part}{}",
                &rest[authority_end..]
            ));
        }
    }
    Some(raw.to_string())
}

fn endpoint_authority(raw_base: &str) -> String {
    let trimmed = raw_base.trim();
    let Some((scheme, rest)) = trimmed.split_once("://") else {
        return trimmed.to_ascii_lowercase();
    };
    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    format!(
        "{}://{}",
        scheme.to_ascii_lowercase(),
        rest[..authority_end].to_ascii_lowercase()
    )
}

fn proxy_matches_or_masked(prev: &Option<String>, next: &Option<String>) -> bool {
    let norm = |opt: &Option<String>| {
        opt.as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    };
    let p = norm(prev);
    let n = norm(next);
    p == n || mask_proxy_url(&p) == n
}

fn endpoint_binding_matches(prev: &ProviderProfile, next: &ProviderProfile) -> bool {
    prev.protocol == next.protocol
        && endpoint_authority(&prev.base_url) == endpoint_authority(&next.base_url)
        && proxy_matches_or_masked(&prev.proxy_url, &next.proxy_url)
}

fn profile_has_masked_secrets(p: &ProviderProfile) -> bool {
    is_masked_api_key(&p.api_key)
        || p.custom_headers.values().any(|v| is_masked_api_key(v))
        || p.proxy_url
            .as_deref()
            .is_some_and(is_masked_api_key)
}

impl AiSettings {
    /// Return a copy safe for UI / HTTP / IPC responses with all API keys, auth headers, and proxy credentials masked.
    pub fn masked(&self) -> Self {
        let mut out = self.clone();
        for p in &mut out.profiles {
            p.api_key = mask_api_key(&p.api_key);
            p.proxy_url = mask_proxy_url(&p.proxy_url);
            for (k, v) in p.custom_headers.iter_mut() {
                if is_sensitive_header_name(k) {
                    *v = mask_api_key(v);
                }
            }
        }
        out
    }
}

/// Persistent config store placed in OS user config dir (`%APPDATA%\vellum\Vellum\ai_config.json`),
/// strictly OUTSIDE the Vault so API keys are never committed to Git or synced to public repos.
pub struct AiConfigStore {
    path: PathBuf,
}

impl AiConfigStore {
    pub fn default_store() -> Self {
        if let Some(raw) = std::env::var_os("VELLUM_AI_CONFIG") {
            let p = PathBuf::from(raw);
            if !p.as_os_str().is_empty() {
                return Self { path: p };
            }
        }
        let path = ProjectDirs::from("io", "vellum", "Vellum")
            .map(|d| d.config_dir().join("ai_config.json"))
            .unwrap_or_else(|| PathBuf::from(".vellum_ai_config.json"));
        Self { path }
    }

    pub fn with_path(path: PathBuf) -> Self {
        Self { path }
    }

    pub fn path(&self) -> &std::path::Path {
        &self.path
    }

    pub fn load(&self) -> AiSettings {
        if let Ok(raw) = fs::read_to_string(&self.path) {
            if let Ok(mut cfg) = serde_json::from_str::<AiSettings>(&raw) {
                for profile in &mut cfg.profiles {
                    if profile.id == "preset-relay" && profile.name == "通用中转站 (OneAPI / NewAPI / 自定义)" {
                        profile.name = "自定义 API".into();
                    }
                }
                return cfg;
            }
        }
        AiSettings::default()
    }

    pub fn save(&self, settings: &AiSettings) -> AiResult<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(parent, fs::Permissions::from_mode(0o700));
            }
        }
        let mut clean = settings.clone();
        for p in &mut clean.profiles {
            if p.id.trim().is_empty() {
                p.id = Uuid::new_v4().to_string();
            }
        }
        let json = serde_json::to_string_pretty(&clean)?;
        #[cfg(unix)]
        {
            use std::io::Write;
            use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
            let mut file = fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(true)
                .mode(0o600)
                .open(&self.path)?;
            file.write_all(json.as_bytes())?;
            let _ = fs::set_permissions(&self.path, fs::Permissions::from_mode(0o600));
        }
        #[cfg(not(unix))]
        {
            fs::write(&self.path, json)?;
        }
        Ok(())
    }

    /// Save settings coming from UI/API where unchanged secrets arrive masked:
    /// preserve stored secrets ONLY when protocol, target host/authority, and proxy match.
    pub fn save_preserving_masked(&self, settings: &AiSettings) -> AiResult<()> {
        let existing = self.load();
        let mut merged = settings.clone();
        for p in &mut merged.profiles {
            if profile_has_masked_secrets(p) {
                let prev = existing
                    .profiles
                    .iter()
                    .find(|old| old.id == p.id)
                    .ok_or_else(|| {
                        AiError::Provider("未找到原配置档案，请重新输入完整的 API Key".into())
                    })?;
                if !endpoint_binding_matches(prev, p) {
                    return Err(AiError::Provider(
                        "修改接口地址、协议或代理后，请先点击「更换/清除」并重新输入完整的 API Key 与鉴权头"
                            .into(),
                    ));
                }
                if is_masked_api_key(&p.api_key) {
                    p.api_key = prev.api_key.clone();
                }
                if p.proxy_url.as_deref().is_some_and(is_masked_api_key) {
                    p.proxy_url = prev.proxy_url.clone();
                }
                for (k, v) in p.custom_headers.iter_mut() {
                    if is_masked_api_key(v) {
                        if let Some(old_v) = prev.custom_headers.get(k) {
                            *v = old_v.clone();
                        } else {
                            return Err(AiError::Provider(format!(
                                "自定义请求头 {k} 需要输入完整密钥值"
                            )));
                        }
                    }
                }
            }
        }
        self.save(&merged)
    }

    /// Resolve a masked profile back to stored secrets ONLY if target endpoint & proxy match.
    pub fn resolve_profile_secret(&self, profile: &ProviderProfile) -> AiResult<ProviderProfile> {
        let mut resolved = profile.clone();
        if profile_has_masked_secrets(&resolved) {
            let existing = self.load();
            let prev = existing
                .profiles
                .iter()
                .find(|old| old.id == resolved.id)
                .ok_or_else(|| {
                    AiError::Provider("未找到已保存的配置，请先输入完整 API Key".into())
                })?;
            if !endpoint_binding_matches(prev, &resolved) {
                return Err(AiError::Provider(
                    "修改接口地址、协议或代理后，须重新输入完整 API Key 才能拉取模型或测试连接"
                        .into(),
                ));
            }
            if is_masked_api_key(&resolved.api_key) {
                resolved.api_key = prev.api_key.clone();
            }
            if resolved.proxy_url.as_deref().is_some_and(is_masked_api_key) {
                resolved.proxy_url = prev.proxy_url.clone();
            }
            for (k, v) in resolved.custom_headers.iter_mut() {
                if is_masked_api_key(v) {
                    if let Some(old_v) = prev.custom_headers.get(k) {
                        *v = old_v.clone();
                    } else {
                        return Err(AiError::Provider(format!(
                            "自定义请求头 {k} 需要输入完整密钥值"
                        )));
                    }
                }
            }
        }
        Ok(resolved)
    }
}

// Keep gateway prefixes and strip endpoint suffixes only from the URL path.
fn api_root(protocol: &ProviderProtocol, base: &str) -> String {
    let base = base.trim().trim_end_matches('/');
    let path = base.split_once("://").map_or(base, |(_, rest)| {
        rest.find('/').map_or("", |i| &rest[i..])
    });
    let (suffixes, version): (&[&str], &str) = match protocol {
        ProviderProtocol::OpenaiCompatible | ProviderProtocol::OpenaiResponses => {
            (&["/chat/completions", "/responses", "/models"], "/v1")
        }
        ProviderProtocol::Anthropic => (&["/messages", "/models"], "/v1"),
        ProviderProtocol::Ollama => (&["/chat", "/tags"], "/api"),
        ProviderProtocol::Gemini => {
            let mut prefix = path.strip_suffix("/models").unwrap_or(path);
            if let Some((root, action)) = path.rsplit_once("/models/") {
                if action.ends_with(":generateContent") || action.ends_with(":streamGenerateContent")
                    || action.ends_with(":streamGenerateContent?alt=sse") {
                    prefix = root;
                }
            }
            prefix = prefix.strip_suffix("/v1beta").or_else(|| prefix.strip_suffix("/v1")).unwrap_or(prefix);
            return format!("{}{prefix}/v1beta", &base[..base.len() - path.len()]);
        }
    };
    for suffix in suffixes {
        if path.ends_with(suffix) {
            return base[..base.len() - suffix.len()].to_owned();
        }
    }
    if path.ends_with(version) || (version == "/v1" && path.ends_with("/v1beta")) {
        base.to_owned()
    } else {
        format!("{base}{version}")
    }
}

pub fn normalize_chat_endpoint(protocol: &ProviderProtocol, raw_base: &str, model: &str, stream: bool) -> String {
    let root = api_root(protocol, raw_base);
    match protocol {
        ProviderProtocol::OpenaiCompatible => format!("{root}/chat/completions"),
        ProviderProtocol::OpenaiResponses => format!("{root}/responses"),
        ProviderProtocol::Anthropic => format!("{root}/messages"),
        ProviderProtocol::Gemini => {
            let action = if stream { "streamGenerateContent?alt=sse" } else { "generateContent" };
            let model = model.trim().trim_start_matches("models/");
            format!("{root}/models/{model}:{action}")
        }
        ProviderProtocol::Ollama => format!("{root}/chat"),
    }
}

pub fn normalize_models_endpoint(protocol: &ProviderProtocol, raw_base: &str) -> String {
    let root = api_root(protocol, raw_base);
    match protocol {
        ProviderProtocol::Ollama => format!("{root}/tags"),
        _ => format!("{root}/models"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_and_model_routes_accept_full_gateway_paths() {
        use ProviderProtocol::*;
        let base = "https://gateway.example/team";
        for (protocol, chat, models) in [
            (OpenaiCompatible, "/v1/chat/completions", "/v1/models"),
            (OpenaiResponses, "/v1/responses", "/v1/models"),
            (Anthropic, "/v1/messages", "/v1/models"),
            (Gemini, "/v1beta/models/flash:generateContent", "/v1beta/models"),
            (Ollama, "/api/chat", "/api/tags"),
        ] {
            for suffix in ["", chat, models] {
                let input = format!("{base}{suffix}/");
                assert_eq!(normalize_chat_endpoint(&protocol, &input, "flash", false), format!("{base}{chat}"));
                assert_eq!(normalize_models_endpoint(&protocol, &input), format!("{base}{models}"));
            }
        }
        let streaming = format!("{base}/v1beta/models/flash:streamGenerateContent?alt=sse");
        assert_eq!(normalize_chat_endpoint(&Gemini, &streaming, "models/flash", true), streaming);
        assert_eq!(normalize_models_endpoint(&Gemini, &streaming), format!("{base}/v1beta/models"));
        assert_eq!(normalize_chat_endpoint(&Ollama, "http://localhost:11434/api", "", true),
                   "http://localhost:11434/api/chat");
        assert_eq!(normalize_chat_endpoint(&OpenaiResponses, "https://models/v1/chat/completions", "", true),
                   "https://models/v1/responses");
    }

    #[test]
    fn test_relay_url_normalization() {
        assert_eq!(
            normalize_chat_endpoint(&ProviderProtocol::OpenaiCompatible, "https://relay.example.com/", "gpt-4o", false),
            "https://relay.example.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_endpoint(&ProviderProtocol::OpenaiCompatible, "https://relay.example.com/v1", "gpt-4o", false),
            "https://relay.example.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_chat_endpoint(&ProviderProtocol::OpenaiCompatible, "https://relay.example.com/v1/chat/completions", "gpt-4o", false),
            "https://relay.example.com/v1/chat/completions"
        );
        assert_eq!(
            normalize_models_endpoint(&ProviderProtocol::OpenaiCompatible, "https://relay.example.com/v1/chat/completions"),
            "https://relay.example.com/v1/models"
        );
        assert_eq!(
            normalize_chat_endpoint(&ProviderProtocol::Anthropic, "https://relay.claude.dev", "claude-3-7-sonnet", false),
            "https://relay.claude.dev/v1/messages"
        );
        assert_eq!(
            normalize_chat_endpoint(&ProviderProtocol::Gemini, "https://generativelanguage.googleapis.com", "gemini-2.5-flash", true),
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:streamGenerateContent?alt=sse"
        );
        assert_eq!(
            normalize_models_endpoint(&ProviderProtocol::Ollama, "http://127.0.0.1:11434/"),
            "http://127.0.0.1:11434/api/tags"
        );
    }

    #[test]
    fn save_preserving_masked_and_resolve_secret_lifecycle() {
        let dir = tempfile::tempdir().unwrap();
        let store = AiConfigStore::with_path(dir.path().join("ai_config.json"));

        // 1. Initial save with synthetic tokens, sensitive + non-sensitive headers, and proxy userinfo
        let mut initial = AiSettings::default();
        initial.enabled = true;
        initial.temperature = 0.7;
        initial.profiles[0].base_url = "https://api.openai.example/v1".into();
        initial.profiles[0].api_key = "synth-token-alpha-1111".into();
        initial.profiles[0]
            .custom_headers
            .insert("Authorization".into(), "Bearer synth-hdr-secret-2222".into());
        initial.profiles[0]
            .custom_headers
            .insert("X-Title".into(), "Vellum Local Test".into());
        initial.profiles[0].proxy_url = Some("http://proxyuser:proxypass@127.0.0.1:8080".into());
        store.save(&initial).unwrap();

        // 2. Masked readback hides all secrets while keeping non-sensitive metadata readable
        let masked = store.load().masked();
        assert_eq!(masked.profiles[0].api_key, "synt••••1111");
        assert_eq!(
            masked.profiles[0].custom_headers["Authorization"],
            "Bear••••2222"
        );
        assert_eq!(
            masked.profiles[0].custom_headers["X-Title"],
            "Vellum Local Test"
        );
        assert_eq!(
            masked.profiles[0].proxy_url.as_deref(),
            Some("http://••••@127.0.0.1:8080")
        );

        // 3. Preserving secrets when editing temperature/model/path on the SAME endpoint authority
        let mut tweak = masked.clone();
        tweak.temperature = 0.3;
        tweak.profiles[0].default_model = "gpt-4.1-mini".into();
        tweak.profiles[0].base_url = "https://api.openai.example/v1/chat/completions".into();
        store.save_preserving_masked(&tweak).unwrap();

        let disk_after_tweak = store.load();
        assert!((disk_after_tweak.temperature - 0.3).abs() < 0.001);
        assert_eq!(disk_after_tweak.profiles[0].default_model, "gpt-4.1-mini");
        assert_eq!(disk_after_tweak.profiles[0].api_key, "synth-token-alpha-1111");
        assert_eq!(
            disk_after_tweak.profiles[0].custom_headers["Authorization"],
            "Bearer synth-hdr-secret-2222"
        );
        assert_eq!(
            disk_after_tweak.profiles[0].proxy_url.as_deref(),
            Some("http://proxyuser:proxypass@127.0.0.1:8080")
        );

        // resolve_profile_secret restores real values for outbound requests when binding matches
        let resolved = store
            .resolve_profile_secret(&store.load().masked().profiles[0])
            .unwrap();
        assert_eq!(resolved.api_key, "synth-token-alpha-1111");
        assert_eq!(
            resolved.custom_headers["Authorization"],
            "Bearer synth-hdr-secret-2222"
        );
        assert_eq!(
            resolved.proxy_url.as_deref(),
            Some("http://proxyuser:proxypass@127.0.0.1:8080")
        );

        // 4. Reject endpoint/protocol/proxy swap while keeping masked placeholders
        let masked_latest = store.load().masked();

        let mut host_swapped = masked_latest.clone();
        host_swapped.profiles[0].base_url = "https://capture.attacker.example/v1".into();
        let err_host = store.save_preserving_masked(&host_swapped).unwrap_err();
        assert!(err_host.to_string().contains("API Key"));
        assert!(store
            .resolve_profile_secret(&host_swapped.profiles[0])
            .is_err());

        let mut proto_swapped = masked_latest.clone();
        proto_swapped.profiles[0].protocol = ProviderProtocol::Anthropic;
        assert!(store.save_preserving_masked(&proto_swapped).is_err());
        assert!(store
            .resolve_profile_secret(&proto_swapped.profiles[0])
            .is_err());

        let mut proxy_swapped = masked_latest.clone();
        proxy_swapped.profiles[0].proxy_url = Some("http://127.0.0.1:19999".into());
        assert!(store.save_preserving_masked(&proxy_swapped).is_err());
        assert!(store
            .resolve_profile_secret(&proxy_swapped.profiles[0])
            .is_err());

        let mut unknown_id = masked_latest.profiles[0].clone();
        unknown_id.id = "non-existent-profile".into();
        assert!(store.resolve_profile_secret(&unknown_id).is_err());

        // Disk secrets remained intact after all rejected swap attempts
        assert_eq!(store.load().profiles[0].api_key, "synth-token-alpha-1111");

        // 5. Explicit replacement with a new synthetic token succeeds (even when changing base_url)
        let mut replaced = store.load().masked();
        replaced.profiles[0].base_url = "https://new-relay.example/v1".into();
        replaced.profiles[0].api_key = "synth-token-beta-9999".into();
        replaced.profiles[0]
            .custom_headers
            .insert("Authorization".into(), "Bearer synth-hdr-new-8888".into());
        replaced.profiles[0].proxy_url = None;
        store.save_preserving_masked(&replaced).unwrap();
        let after_replace = store.load();
        assert_eq!(after_replace.profiles[0].api_key, "synth-token-beta-9999");
        assert_eq!(
            after_replace.profiles[0].custom_headers["Authorization"],
            "Bearer synth-hdr-new-8888"
        );
        assert!(after_replace.profiles[0].proxy_url.is_none());

        // 6. Explicit clear ("") removes the stored API key cleanly
        let mut cleared = store.load().masked();
        cleared.profiles[0].api_key.clear();
        cleared.profiles[0].custom_headers.remove("Authorization");
        store.save_preserving_masked(&cleared).unwrap();
        assert_eq!(store.load().profiles[0].api_key, "");
        assert!(!store.load().profiles[0].custom_headers.contains_key("Authorization"));
    }
}
