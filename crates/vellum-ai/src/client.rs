use crate::providers::{
    normalize_chat_endpoint, normalize_models_endpoint, AiError, AiResult, ProviderProfile,
    ProviderProtocol,
};
use futures_util::StreamExt;
use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as JsonValue};
use std::time::{Duration, Instant};
use vellum_index::VaultIndex;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessage {
    /// "system" | "user" | "assistant"
    pub role: String,
    pub content: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RagCitation {
    pub path: String,
    pub title: String,
    pub snippet: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatRequest {
    pub profile_id: Option<String>,
    pub model: Option<String>,
    pub messages: Vec<ChatMessage>,
    #[serde(default)]
    pub use_rag: bool,
    #[serde(default)]
    pub active_note_path: Option<String>,
    #[serde(default)]
    pub active_note_content: Option<String>,
    #[serde(default)]
    pub temperature: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatResponse {
    pub content: String,
    pub model: String,
    pub latency_ms: u64,
    pub citations: Vec<RagCitation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConnectionTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub status_code: Option<u16>,
    pub model_used: String,
    pub reply_preview: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InlineAiRequest {
    /// "continue" | "improve" | "summarize" | "translate_zh" | "translate_en" | "extract_tasks" | "outline" | "custom"
    pub action: String,
    pub selected_text: String,
    pub note_context: Option<String>,
    pub custom_prompt: Option<String>,
    pub profile_id: Option<String>,
    pub model: Option<String>,
}

pub struct AiClient;

impl AiClient {
    fn build_http(profile: &ProviderProfile, timeout_secs: u64) -> AiResult<reqwest::Client> {
        let mut builder = reqwest::Client::builder()
            .timeout(Duration::from_secs(timeout_secs))
            .user_agent("Vellum-Notebook/0.1");

        if let Some(ref proxy_url) = profile.proxy_url {
            if !proxy_url.trim().is_empty() {
                let proxy = reqwest::Proxy::all(proxy_url.trim())
                    .map_err(|e| AiError::Provider(format!("Invalid proxy URL: {e}")))?;
                builder = builder.proxy(proxy);
            }
        }
        Ok(builder.build()?)
    }

    fn build_headers(profile: &ProviderProfile) -> AiResult<HeaderMap> {
        let mut headers = HeaderMap::new();
        headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));

        let key = profile.api_key.trim();
        match profile.protocol {
            ProviderProtocol::OpenaiCompatible | ProviderProtocol::OpenaiResponses => {
                if !key.is_empty() {
                    let val = HeaderValue::from_str(&format!("Bearer {key}"))
                        .map_err(|e| AiError::Provider(format!("Invalid API key header: {e}")))?;
                    headers.insert(AUTHORIZATION, val);
                }
            }
            ProviderProtocol::Anthropic => {
                if !key.is_empty() {
                    let val = HeaderValue::from_str(key)
                        .map_err(|e| AiError::Provider(format!("Invalid API key header: {e}")))?;
                    headers.insert(HeaderName::from_static("x-api-key"), val);
                }
                headers.insert(
                    HeaderName::from_static("anthropic-version"),
                    HeaderValue::from_static("2023-06-01"),
                );
            }
            ProviderProtocol::Gemini => {
                if !key.is_empty() {
                    let val = HeaderValue::from_str(key)
                        .map_err(|e| AiError::Provider(format!("Invalid API key header: {e}")))?;
                    headers.insert(HeaderName::from_static("x-goog-api-key"), val);
                }
            }
            ProviderProtocol::Ollama => {}
        }

        for (k, v) in &profile.custom_headers {
            if let (Ok(name), Ok(val)) = (
                HeaderName::from_bytes(k.trim().as_bytes()),
                HeaderValue::from_str(v.trim()),
            ) {
                headers.insert(name, val);
            }
        }
        Ok(headers)
    }

    /// Fetch available models directly from official or relay `/v1/models`, Gemini `/v1beta/models`, or Ollama `/api/tags`.
    pub async fn fetch_models(profile: &ProviderProfile) -> AiResult<Vec<String>> {
        let client = Self::build_http(profile, 20)?;
        let headers = Self::build_headers(profile)?;
        let url = normalize_models_endpoint(&profile.protocol, &profile.base_url);

        let resp = client.get(&url).headers(headers).send().await?;
        let status = resp.status();
        let text = resp.text().await?;
        if !status.is_success() {
            return Err(AiError::Provider(format!(
                "HTTP {}: {}",
                status.as_u16(),
                text.chars().take(240).collect::<String>()
            )));
        }

        let json: JsonValue = serde_json::from_str(&text)
            .map_err(|e| AiError::Provider(format!("Invalid JSON from models endpoint: {e}")))?;

        let mut models = Vec::new();
        match profile.protocol {
            ProviderProtocol::OpenaiCompatible | ProviderProtocol::OpenaiResponses | ProviderProtocol::Anthropic => {
                if let Some(arr) = json.get("data").and_then(|v| v.as_array()) {
                    for item in arr {
                        if let Some(id) = item.get("id").and_then(|v| v.as_str()) {
                            models.push(id.to_string());
                        }
                    }
                }
            }
            ProviderProtocol::Gemini => {
                if let Some(arr) = json.get("models").and_then(|v| v.as_array()) {
                    for item in arr {
                        if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                            models.push(name.trim_start_matches("models/").to_string());
                        }
                    }
                }
            }
            ProviderProtocol::Ollama => {
                if let Some(arr) = json.get("models").and_then(|v| v.as_array()) {
                    for item in arr {
                        if let Some(name) = item.get("name").and_then(|v| v.as_str()) {
                            models.push(name.to_string());
                        }
                    }
                }
            }
        }
        models.sort();
        models.dedup();
        Ok(models)
    }

    /// Ping the provider with a minimal completion request and measure real latency + error diagnostics.
    pub async fn test_connection(profile: &ProviderProfile) -> ConnectionTestResult {
        let model = profile.default_model.clone();
        let start = Instant::now();
        let msgs = vec![ChatMessage {
            role: "user".into(),
            content: "Reply with just: OK".into(),
        }];

        match Self::chat_complete(profile, &model, &msgs, 0.0).await {
            Ok(reply) => ConnectionTestResult {
                ok: true,
                latency_ms: start.elapsed().as_millis() as u64,
                status_code: Some(200),
                model_used: model,
                reply_preview: Some(reply.chars().take(120).collect()),
                error: None,
            },
            Err(e) => ConnectionTestResult {
                ok: false,
                latency_ms: start.elapsed().as_millis() as u64,
                status_code: None,
                model_used: model,
                reply_preview: None,
                error: Some(e.to_string()),
            },
        }
    }

    /// Non-streaming text completion using the selected wire protocol.
    pub async fn chat_complete(
        profile: &ProviderProfile,
        model: &str,
        messages: &[ChatMessage],
        temperature: f32,
    ) -> AiResult<String> {
        let client = Self::build_http(profile, 90)?;
        let headers = Self::build_headers(profile)?;
        let url = normalize_chat_endpoint(&profile.protocol, &profile.base_url, model, false);
        let payload = build_chat_payload(&profile.protocol, model, messages, temperature, false);

        let resp = client.post(&url).headers(headers).json(&payload).send().await?;
        let status = resp.status();
        let body_text = resp.text().await?;
        if !status.is_success() {
            return Err(AiError::Provider(format!(
                "HTTP {}: {}",
                status.as_u16(),
                body_text.chars().take(320).collect::<String>()
            )));
        }

        let json: JsonValue = serde_json::from_str(&body_text)?;
        extract_complete_text(&profile.protocol, &json)
            .ok_or_else(|| AiError::Provider(format!("Unexpected response shape: {}", body_text.chars().take(240).collect::<String>())))
    }

    /// Streaming chat completion emitting chunks incrementally via `on_chunk`.
    pub async fn chat_stream<F, Fut>(
        profile: &ProviderProfile,
        model: &str,
        messages: &[ChatMessage],
        temperature: f32,
        mut on_chunk: F,
    ) -> AiResult<String>
    where
        F: FnMut(String) -> Fut + Send,
        Fut: std::future::Future<Output = ()> + Send,
    {
        let client = Self::build_http(profile, 180)?;
        let headers = Self::build_headers(profile)?;
        let url = normalize_chat_endpoint(&profile.protocol, &profile.base_url, model, true);
        let payload = build_chat_payload(&profile.protocol, model, messages, temperature, true);

        let resp = client.post(&url).headers(headers).json(&payload).send().await?;
        let status = resp.status();
        if !status.is_success() {
            let err_txt = resp.text().await.unwrap_or_default();
            return Err(AiError::Provider(format!(
                "HTTP {}: {}",
                status.as_u16(),
                err_txt.chars().take(320).collect::<String>()
            )));
        }

        let mut full = String::new();
        let mut pending = Vec::new();
        let mut stream = resp.bytes_stream();
        let mut completed = false;
        // TCP chunks may split even a single UTF-8 character. Decode complete
        // lines only, including a final NDJSON or SSE line without a newline.
        let mut receive = |bytes: &[u8]| -> AiResult<Option<String>> {
            let line = std::str::from_utf8(bytes)
                .map_err(|_| AiError::Provider("接口返回的文本编码无效".into()))?.trim();
            let data = match line.strip_prefix("data:") {
                Some(data) => data.trim(),
                None if profile.protocol == ProviderProtocol::Ollama => line,
                None => return Ok(None),
            };
            if data.is_empty() || data == "[DONE]" {
                return Ok(None);
            }
            let json: JsonValue = serde_json::from_str(data)?;
            if json.get("error").is_some_and(|v| !v.is_null()) {
                return Err(AiError::Provider("接口返回错误，请检查配置和模型权限".into()));
            }
            if profile.protocol == ProviderProtocol::OpenaiResponses {
                match json["type"].as_str() {
                    Some("response.completed") => completed = true,
                    Some("response.incomplete" | "response.failed" | "error") => {
                        return Err(AiError::Provider("Responses 请求失败或未完成".into()));
                    }
                    _ => {}
                }
            }
            Ok(extract_stream_delta(&profile.protocol, &json).filter(|s| !s.is_empty()))
        };
        while let Some(chunk) = stream.next().await {
            for part in chunk?.split_inclusive(|b| *b == b'\n') {
                pending.extend_from_slice(part);
                if part.ends_with(b"\n") {
                    if let Some(delta) = receive(&pending)? {
                        full.push_str(&delta);
                        on_chunk(delta).await;
                    }
                    pending.clear();
                }
            }
        }
        if !pending.is_empty() {
            if let Some(delta) = receive(&pending)? {
                full.push_str(&delta);
                on_chunk(delta).await;
            }
        }
        if profile.protocol == ProviderProtocol::OpenaiResponses && !completed {
            return Err(AiError::Provider("Responses 流在完成前中断".into()));
        }
        if full.is_empty() {
            return Err(AiError::Provider("接口没有返回文本，请检查协议和模型".into()));
        }
        Ok(full)
    }

    /// Build grounded Vault RAG messages using Rust SQLite FTS5 search hits.
    pub fn build_rag_messages(
        index: &VaultIndex,
        system_prompt: &str,
        req: &ChatRequest,
        top_k: usize,
    ) -> (Vec<ChatMessage>, Vec<RagCitation>) {
        let mut citations = Vec::new();
        let mut ctx_blocks = Vec::new();

        if let (Some(ref path), Some(ref content)) = (&req.active_note_path, &req.active_note_content) {
            let excerpt: String = content.chars().take(1800).collect();
            ctx_blocks.push(format!("【当前打开笔记：{path}】\n{excerpt}"));
        }

        if req.use_rag {
            if let Some(last_user) = req.messages.iter().rev().find(|m| m.role == "user") {
                if let Ok(hits) = index.search(&last_user.content, top_k) {
                    for hit in hits {
                        citations.push(RagCitation {
                            path: hit.path.clone(),
                            title: hit.title.clone(),
                            snippet: hit.snippet.clone(),
                        });
                        ctx_blocks.push(format!(
                            "【知识库参考：[[{}]] ({})】\n{}",
                            hit.title, hit.path, hit.snippet
                        ));
                    }
                }
            }
        }

        let mut final_msgs = Vec::new();
        let combined_sys = if ctx_blocks.is_empty() {
            system_prompt.to_string()
        } else {
            format!(
                "{system_prompt}\n\n以下是从用户本地知识库检索到的参考资料：\n\n{}",
                ctx_blocks.join("\n\n---\n\n")
            )
        };
        final_msgs.push(ChatMessage {
            role: "system".into(),
            content: combined_sys,
        });
        for m in &req.messages {
            if m.role != "system" {
                final_msgs.push(m.clone());
            }
        }
        (final_msgs, citations)
    }

    /// Build prompt messages for editor inline `/ai` actions.
    pub fn build_inline_messages(req: &InlineAiRequest) -> Vec<ChatMessage> {
        let instruction = match req.action.as_str() {
            "continue" => "请延续下文风格与逻辑自然续写 1~2 段 Markdown 内容，不要重复已有文本：",
            "improve" => "请润色以下内容，使其表达更清晰、精炼、专业，保留原有 Markdown 结构：",
            "summarize" => "请用简洁的要点（Markdown 无序列表）总结以下内容的核心观点：",
            "translate_zh" => "请将以下内容自然准确地翻译为简体中文，保留 Markdown 格式：",
            "translate_en" => "Translate the following content into clear, idiomatic English while preserving Markdown formatting:",
            "extract_tasks" => "请从以下内容中提取可执行待办事项，输出为标准 Markdown 任务列表 `- [ ] ...`：",
            "outline" => "请根据以下主题或草稿生成结构清晰的 Markdown 多级大纲：",
            _ => req.custom_prompt.as_deref().unwrap_or("请协助优化以下 Markdown 内容："),
        };

        let mut user_text = format!("{instruction}\n\n{}", req.selected_text);
        if let Some(ref ctx) = req.note_context {
            if !ctx.trim().is_empty() {
                let snippet: String = ctx.chars().take(1200).collect();
                user_text.push_str(&format!("\n\n（所在笔记背景片段仅供参考：\n{snippet}\n）"));
            }
        }

        vec![
            ChatMessage {
                role: "system".into(),
                content: "你是专业的写作与知识管理助手，请直接输出最终可用的 Markdown 结果，不要多余寒暄。".into(),
            },
            ChatMessage {
                role: "user".into(),
                content: user_text,
            },
        ]
    }
}

fn build_chat_payload(
    protocol: &ProviderProtocol,
    model: &str,
    messages: &[ChatMessage],
    temperature: f32,
    stream: bool,
) -> JsonValue {
    match protocol {
        ProviderProtocol::OpenaiCompatible => json!({
            "model": model,
            "messages": messages,
            "temperature": temperature,
            "stream": stream
        }),
        ProviderProtocol::OpenaiResponses => json!({
            "model": model,
            "input": messages,
            "store": false,
            "stream": stream
        }),
        ProviderProtocol::Anthropic => {
            let sys: String = messages
                .iter()
                .filter(|m| m.role == "system")
                .map(|m| m.content.as_str())
                .collect::<Vec<_>>()
                .join("\n\n");
            let non_sys: Vec<JsonValue> = messages
                .iter()
                .filter(|m| m.role != "system")
                .map(|m| json!({ "role": m.role, "content": m.content }))
                .collect();
            let mut body = json!({
                "model": model,
                "max_tokens": 4096,
                "temperature": temperature,
                "stream": stream,
                "messages": non_sys
            });
            if !sys.is_empty() {
                body["system"] = JsonValue::String(sys);
            }
            body
        }
        ProviderProtocol::Gemini => {
            let sys: String = messages
                .iter()
                .filter(|m| m.role == "system")
                .map(|m| m.content.as_str())
                .collect::<Vec<_>>()
                .join("\n\n");
            let contents: Vec<JsonValue> = messages
                .iter()
                .filter(|m| m.role != "system")
                .map(|m| {
                    let role = if m.role == "assistant" { "model" } else { "user" };
                    json!({ "role": role, "parts": [{ "text": m.content }] })
                })
                .collect();
            let mut body = json!({
                "contents": contents,
                "generationConfig": { "temperature": temperature }
            });
            if !sys.is_empty() {
                body["systemInstruction"] = json!({ "parts": [{ "text": sys }] });
            }
            body
        }
        ProviderProtocol::Ollama => json!({
            "model": model,
            "messages": messages,
            "stream": stream,
            "options": { "temperature": temperature }
        }),
    }
}

fn extract_complete_text(protocol: &ProviderProtocol, json: &JsonValue) -> Option<String> {
    match protocol {
        ProviderProtocol::OpenaiCompatible => json
            .pointer("/choices/0/message/content")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ProviderProtocol::OpenaiResponses => {
            if matches!(json["status"].as_str(), Some("failed" | "incomplete" | "cancelled")) {
                return None;
            }
            let mut text = String::new();
            for item in json["output"].as_array()? {
                if item["type"] != "message" { continue; }
                for part in item["content"].as_array().into_iter().flatten() {
                    let value = match part["type"].as_str() {
                        Some("output_text") => part["text"].as_str(),
                        Some("refusal") => part["refusal"].as_str(),
                        _ => None,
                    };
                    if let Some(value) = value { text.push_str(value); }
                }
            }
            (!text.is_empty()).then_some(text)
        }
        ProviderProtocol::Anthropic => json
            .pointer("/content/0/text")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ProviderProtocol::Gemini => json
            .pointer("/candidates/0/content/parts/0/text")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ProviderProtocol::Ollama => json
            .pointer("/message/content")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
    }
}

fn extract_stream_delta(protocol: &ProviderProtocol, json: &JsonValue) -> Option<String> {
    match protocol {
        ProviderProtocol::OpenaiCompatible => json
            .pointer("/choices/0/delta/content")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ProviderProtocol::OpenaiResponses => match json["type"].as_str() {
            Some("response.output_text.delta" | "response.refusal.delta") =>
                json["delta"].as_str().map(str::to_owned),
            _ => None,
        },
        ProviderProtocol::Anthropic => json
            .pointer("/delta/text")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ProviderProtocol::Gemini => json
            .pointer("/candidates/0/content/parts/0/text")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        ProviderProtocol::Ollama => json
            .pointer("/message/content")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
    }
}
