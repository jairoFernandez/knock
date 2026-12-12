//! A small LLM client: Ollama first, any OpenAI-compatible endpoint second.
//!
//! No SDK. Two wire protocols, one `reqwest` client, and the parsing that
//! actually matters kept pure so it can be tested without a model: pulling JSON
//! out of a reply that came wrapped in prose, resolving a model name against
//! what is installed, and reading a streamed chunk.

use anyhow::{anyhow, bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::time::Duration;

pub const DEFAULT_OLLAMA_URL: &str = "http://localhost:11434";
pub const DEFAULT_OPENAI_URL: &str = "https://api.openai.com/v1";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
    /// Ollama's own API, on localhost by default.
    Ollama,
    /// Anything that speaks `/chat/completions`.
    Openai,
}

impl Provider {
    pub fn default_url(self) -> &'static str {
        match self {
            Provider::Ollama => DEFAULT_OLLAMA_URL,
            Provider::Openai => DEFAULT_OPENAI_URL,
        }
    }
}

/// How to reach the model. The API key is never part of this: it lives in its
/// own file with its own permissions and is read at call time, so it cannot
/// travel to the UI inside a settings payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfig {
    pub provider: Provider,
    /// Empty means the provider's default.
    #[serde(default)]
    pub base_url: String,
    /// Empty means "whatever is installed", resolved per call on Ollama.
    #[serde(default)]
    pub model: String,
    #[serde(default = "default_temperature")]
    pub temperature: f32,
    #[serde(default = "default_timeout_ms")]
    pub timeout_ms: u64,
}

fn default_temperature() -> f32 {
    0.7
}

fn default_timeout_ms() -> u64 {
    180_000
}

impl Default for LlmConfig {
    fn default() -> Self {
        LlmConfig {
            provider: Provider::Ollama,
            base_url: String::new(),
            model: String::new(),
            temperature: default_temperature(),
            timeout_ms: default_timeout_ms(),
        }
    }
}

impl LlmConfig {
    pub fn url(&self) -> String {
        let base = if self.base_url.trim().is_empty() {
            self.provider.default_url()
        } else {
            self.base_url.trim()
        };
        base.trim_end_matches('/').to_string()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Message {
    pub role: String,
    pub content: String,
}

impl Message {
    pub fn system(content: impl Into<String>) -> Self {
        Message {
            role: "system".into(),
            content: content.into(),
        }
    }
    pub fn user(content: impl Into<String>) -> Self {
        Message {
            role: "user".into(),
            content: content.into(),
        }
    }
    pub fn assistant(content: impl Into<String>) -> Self {
        Message {
            role: "assistant".into(),
            content: content.into(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct ChatOptions {
    /// Ask for strict JSON: `format: json` on Ollama, `response_format` on OpenAI.
    pub json: bool,
    pub temperature: Option<f32>,
    /// Cap on generated tokens.
    pub max_tokens: Option<u32>,
    pub timeout_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Model {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

/// What the UI shows about the endpoint: reachable, which model will really be
/// used, and everything there is to choose from.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmStatus {
    pub ok: bool,
    pub provider: Provider,
    pub url: String,
    /// The model requests will really use.
    pub model: String,
    pub models: Vec<Model>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub warning: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// Whether an API key is stored. Never the key itself.
    pub has_key: bool,
}

fn client(timeout: Duration) -> Result<reqwest::Client> {
    reqwest::Client::builder()
        .timeout(timeout)
        .build()
        .context("build the HTTP client")
}

fn timeout_of(cfg: &LlmConfig, opts: &ChatOptions) -> Duration {
    Duration::from_millis(opts.timeout_ms.unwrap_or(cfg.timeout_ms).max(1_000))
}

/// List the models the endpoint has.
pub async fn models(cfg: &LlmConfig, api_key: Option<&str>) -> Result<Vec<Model>> {
    let http = client(Duration::from_secs(15))?;
    match cfg.provider {
        Provider::Ollama => {
            let url = format!("{}/api/tags", cfg.url());
            let body: serde_json::Value = http
                .get(&url)
                .send()
                .await
                .with_context(|| format!("GET {url}"))?
                .error_for_status()?
                .json()
                .await
                .context("parse the model list")?;
            Ok(body
                .get("models")
                .and_then(|m| m.as_array())
                .map(|list| {
                    list.iter()
                        .filter_map(|m| {
                            Some(Model {
                                name: m.get("name")?.as_str()?.to_string(),
                                size: m.get("size").and_then(|s| s.as_u64()),
                            })
                        })
                        .collect()
                })
                .unwrap_or_default())
        }
        Provider::Openai => {
            let url = format!("{}/models", cfg.url());
            let mut req = http.get(&url);
            if let Some(key) = api_key {
                req = req.bearer_auth(key);
            }
            let body: serde_json::Value = req
                .send()
                .await
                .with_context(|| format!("GET {url}"))?
                .error_for_status()?
                .json()
                .await
                .context("parse the model list")?;
            Ok(body
                .get("data")
                .and_then(|d| d.as_array())
                .map(|list| {
                    list.iter()
                        .filter_map(|m| {
                            Some(Model {
                                name: m.get("id")?.as_str()?.to_string(),
                                size: None,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default())
        }
    }
}

/// Ollama addresses a model by its full `name:tag`. A configured
/// `qwen2.5-coder` does **not** match an installed `qwen2.5-coder:7b` — the
/// request 404s. So the configured name is resolved against what is installed,
/// and an empty or missing one degrades to something that works instead of
/// failing every call.
pub fn resolve_model(requested: &str, installed: &[Model]) -> Option<String> {
    let names: Vec<&str> = installed.iter().map(|m| m.name.as_str()).collect();
    let want = requested.trim();
    if !want.is_empty() {
        if names.contains(&want) {
            return Some(want.to_string());
        }
        // A name without a tag: take the first installed tag of it.
        if !want.contains(':') {
            if let Some(tagged) = names.iter().find(|n| {
                n.split(':')
                    .next()
                    .map(|base| base == want)
                    .unwrap_or(false)
            }) {
                return Some((*tagged).to_string());
            }
        }
    }
    // Nothing configured, or nothing matching. Pick the biggest model that can
    // hold a conversation at all.
    //
    // "Prefer a coding model" was the obvious rule and the wrong one: on a
    // machine holding qwen2.5-coder:0.5b beside a 27B general model, the name
    // picked the 0.5B, which cannot write a problem that survives its own
    // tests. Size is the better signal, and an embedding model has to be ruled
    // out first — it is not a chat model and every request to it fails.
    let mut candidates: Vec<&Model> = installed
        .iter()
        .filter(|m| !is_embedding_model(&m.name))
        .collect();
    if candidates.is_empty() {
        candidates = installed.iter().collect();
    }
    candidates
        .iter()
        .max_by_key(|m| m.size.unwrap_or(0))
        .filter(|m| m.size.unwrap_or(0) > 0)
        .or_else(|| {
            // No sizes to go by, as on an OpenAI-compatible endpoint: the name
            // is all there is.
            candidates
                .iter()
                .find(|m| m.name.contains("coder") || m.name.contains("code"))
                .or_else(|| candidates.first())
        })
        .map(|m| m.name.clone())
}

/// Embedding models answer no chat request. They sit in the same list as the
/// rest, so they have to be recognised by name.
fn is_embedding_model(name: &str) -> bool {
    const MARKERS: [&str; 5] = ["embed", "bge-", "bge:", "minilm", "e5-"];
    let lower = name.to_lowercase();
    MARKERS.iter().any(|m| lower.contains(m))
}

/// Reachability probe. Never fails: an unreachable endpoint is a status, not an
/// error, because the UI has to render it either way.
pub async fn ping(cfg: &LlmConfig, api_key: Option<&str>) -> LlmStatus {
    let mut status = LlmStatus {
        ok: false,
        provider: cfg.provider,
        url: cfg.url(),
        model: cfg.model.clone(),
        models: Vec::new(),
        warning: None,
        error: None,
        has_key: api_key.is_some(),
    };
    match models(cfg, api_key).await {
        Ok(list) => {
            match resolve_model(&cfg.model, &list) {
                Some(model) => {
                    if !cfg.model.trim().is_empty() && model != cfg.model.trim() {
                        status.warning = Some(format!(
                            "\"{}\" is not installed — using \"{model}\"",
                            cfg.model.trim()
                        ));
                    }
                    status.model = model;
                    status.ok = true;
                }
                None => {
                    status.error = Some(
                        "the endpoint answered but has no models — pull one first".to_string(),
                    );
                }
            }
            status.models = list;
        }
        Err(e) => status.error = Some(root_cause(&e)),
    }
    status
}

/// The innermost message of an error chain: "connection refused" is what the
/// user can act on, "GET http://… failed" is not.
fn root_cause(e: &anyhow::Error) -> String {
    e.chain()
        .last()
        .map(|c| c.to_string())
        .unwrap_or_else(|| e.to_string())
}

/// One chat turn. Returns the assistant's content.
pub async fn chat(
    cfg: &LlmConfig,
    api_key: Option<&str>,
    messages: &[Message],
    opts: &ChatOptions,
) -> Result<String> {
    let model = effective_model(cfg, api_key).await?;
    let http = client(timeout_of(cfg, opts))?;
    let temperature = opts.temperature.unwrap_or(cfg.temperature);

    match cfg.provider {
        Provider::Ollama => {
            let mut body = serde_json::json!({
                "model": model,
                "messages": messages,
                "stream": false,
                "options": { "temperature": temperature },
                // A thinking model counts hidden reasoning against the token
                // budget and then returns empty content; the calls here want an
                // answer, not deliberation.
                "think": false,
            });
            if opts.json {
                body["format"] = serde_json::json!("json");
            }
            if let Some(max) = opts.max_tokens {
                body["options"]["num_predict"] = serde_json::json!(max);
            }
            let url = format!("{}/api/chat", cfg.url());
            let reply: serde_json::Value = send(&http, &url, body, api_key).await?;
            Ok(reply
                .pointer("/message/content")
                .and_then(|c| c.as_str())
                .unwrap_or_default()
                .to_string())
        }
        Provider::Openai => {
            let mut body = serde_json::json!({
                "model": model,
                "messages": messages,
                "temperature": temperature,
            });
            if opts.json {
                body["response_format"] = serde_json::json!({ "type": "json_object" });
            }
            if let Some(max) = opts.max_tokens {
                body["max_tokens"] = serde_json::json!(max);
            }
            let url = format!("{}/chat/completions", cfg.url());
            let reply: serde_json::Value = send(&http, &url, body, api_key).await?;
            Ok(reply
                .pointer("/choices/0/message/content")
                .and_then(|c| c.as_str())
                .unwrap_or_default()
                .to_string())
        }
    }
}

/// A chat turn that reports tokens as they arrive. Returns the whole reply.
///
/// Streaming is not a nicety here: a local model takes tens of seconds, and a
/// coach that shows nothing until it is done looks broken.
pub async fn chat_stream<F>(
    cfg: &LlmConfig,
    api_key: Option<&str>,
    messages: &[Message],
    opts: &ChatOptions,
    mut on_token: F,
) -> Result<String>
where
    F: FnMut(&str),
{
    let model = effective_model(cfg, api_key).await?;
    let http = client(timeout_of(cfg, opts))?;
    let temperature = opts.temperature.unwrap_or(cfg.temperature);
    let (url, body) = match cfg.provider {
        Provider::Ollama => (
            format!("{}/api/chat", cfg.url()),
            serde_json::json!({
                "model": model,
                "messages": messages,
                "stream": true,
                "think": false,
                "options": { "temperature": temperature },
            }),
        ),
        Provider::Openai => (
            format!("{}/chat/completions", cfg.url()),
            serde_json::json!({
                "model": model,
                "messages": messages,
                "temperature": temperature,
                "stream": true,
            }),
        ),
    };

    let mut req = http.post(&url).json(&body);
    if let Some(key) = api_key {
        req = req.bearer_auth(key);
    }
    let mut resp = req.send().await.with_context(|| format!("POST {url}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp.text().await.unwrap_or_default();
        bail!("{} returned {status}: {}", url, detail.trim());
    }

    let mut whole = String::new();
    let mut pending = String::new();
    while let Some(chunk) = resp.chunk().await.context("read the stream")? {
        pending.push_str(&String::from_utf8_lossy(&chunk));
        // A chunk can split a line in half, so only whole lines are parsed and
        // the remainder waits for the next one.
        while let Some(end) = pending.find('\n') {
            let line: String = pending.drain(..=end).collect();
            if let Some(token) = parse_stream_line(cfg.provider, line.trim()) {
                on_token(&token);
                whole.push_str(&token);
            }
        }
    }
    if let Some(token) = parse_stream_line(cfg.provider, pending.trim()) {
        on_token(&token);
        whole.push_str(&token);
    }
    Ok(whole)
}

/// The content carried by one line of a streamed reply, if it carries any.
///
/// Ollama streams NDJSON; an OpenAI-compatible endpoint streams SSE, where the
/// payload is on a `data:` line and `[DONE]` ends it.
pub fn parse_stream_line(provider: Provider, line: &str) -> Option<String> {
    if line.is_empty() {
        return None;
    }
    let payload = match provider {
        Provider::Ollama => line,
        Provider::Openai => {
            let data = line.strip_prefix("data:")?.trim();
            if data == "[DONE]" {
                return None;
            }
            data
        }
    };
    let value: serde_json::Value = serde_json::from_str(payload).ok()?;
    let content = match provider {
        Provider::Ollama => value.pointer("/message/content"),
        Provider::Openai => value.pointer("/choices/0/delta/content"),
    };
    content
        .and_then(|c| c.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

async fn send(
    http: &reqwest::Client,
    url: &str,
    body: serde_json::Value,
    api_key: Option<&str>,
) -> Result<serde_json::Value> {
    let mut req = http.post(url).json(&body);
    if let Some(key) = api_key {
        req = req.bearer_auth(key);
    }
    let resp = req.send().await.with_context(|| format!("POST {url}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let detail = resp.text().await.unwrap_or_default();
        bail!("{url} returned {status}: {}", detail.trim());
    }
    resp.json().await.context("parse the reply")
}

async fn effective_model(cfg: &LlmConfig, api_key: Option<&str>) -> Result<String> {
    if cfg.provider == Provider::Openai {
        let model = cfg.model.trim();
        if model.is_empty() {
            bail!("no model configured");
        }
        return Ok(model.to_string());
    }
    // Ollama: a name without a tag, or a model that was never pulled, is a 404
    // on every request. Ask what is installed and pick from it.
    let installed = models(cfg, api_key).await?;
    resolve_model(&cfg.model, &installed)
        .ok_or_else(|| anyhow!("no models installed at {} — pull one first", cfg.url()))
}

/// Chat, then read the reply as JSON.
pub async fn chat_json<T: serde::de::DeserializeOwned>(
    cfg: &LlmConfig,
    api_key: Option<&str>,
    messages: &[Message],
    opts: &ChatOptions,
) -> Result<(T, String)> {
    let raw = chat(
        cfg,
        api_key,
        messages,
        &ChatOptions {
            json: true,
            ..opts.clone()
        },
    )
    .await?;
    let slice = extract_json(&raw)
        .ok_or_else(|| anyhow!("the model returned no JSON:\n{}", truncate(&raw, 600)))?;
    let parsed = serde_json::from_str::<T>(slice)
        .with_context(|| format!("the model's JSON did not fit:\n{}", truncate(slice, 600)))?;
    Ok((parsed, raw))
}

/// The JSON object or array inside a reply.
///
/// Asked for JSON, a model still returns it inside ```json fences, after a
/// sentence of preamble, or with a trailing "Hope this helps!". Finding the
/// outermost braces is what makes those replies usable instead of a retry.
pub fn extract_json(raw: &str) -> Option<&str> {
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    let bytes = text.as_bytes();
    let open = bytes.iter().position(|b| *b == b'{' || *b == b'[')?;
    let opener = bytes[open];
    let closer = if opener == b'{' { b'}' } else { b']' };

    let mut depth = 0usize;
    let mut in_string = false;
    let mut escaped = false;
    for (i, b) in bytes.iter().enumerate().skip(open) {
        if in_string {
            // A quote right after a backslash is part of the string, so the
            // escape has to be tracked or `"a\""` ends it early.
            if escaped {
                escaped = false;
            } else if *b == b'\\' {
                escaped = true;
            } else if *b == b'"' {
                in_string = false;
            }
            continue;
        }
        match *b {
            b'"' => in_string = true,
            b if b == opener => depth += 1,
            b if b == closer => {
                depth -= 1;
                if depth == 0 {
                    return Some(&text[open..=i]);
                }
            }
            _ => {}
        }
    }
    None
}

fn truncate(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    let mut end = max;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}…", &s[..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sized(entries: &[(&str, u64)]) -> Vec<Model> {
        entries
            .iter()
            .map(|(name, size)| Model {
                name: name.to_string(),
                size: Some(*size),
            })
            .collect()
    }

    fn installed(names: &[&str]) -> Vec<Model> {
        names
            .iter()
            .map(|n| Model {
                name: n.to_string(),
                size: None,
            })
            .collect()
    }

    #[test]
    fn a_configured_model_wins_when_it_is_installed() {
        let list = installed(&["llama3:8b", "qwen2.5-coder:7b"]);
        assert_eq!(
            resolve_model("qwen2.5-coder:7b", &list).as_deref(),
            Some("qwen2.5-coder:7b")
        );
    }

    #[test]
    fn a_name_without_a_tag_resolves_to_an_installed_tag() {
        let list = installed(&["llama3:8b", "qwen2.5-coder:7b"]);
        // This is the one that used to 404 every request.
        assert_eq!(
            resolve_model("qwen2.5-coder", &list).as_deref(),
            Some("qwen2.5-coder:7b")
        );
    }

    #[test]
    fn nothing_configured_takes_the_biggest_model_that_can_chat() {
        // The case this rule exists for: a 0.5B with "coder" in its name beside
        // a 27B general model. The name used to win, and the 0.5B cannot write
        // a problem that survives its own tests.
        let list = sized(&[
            ("qwen2.5-coder:0.5b", 400_000_000),
            ("qwen3.6:27b", 17_770_000_000),
            ("nomic-embed-text:latest", 270_000_000),
        ]);
        assert_eq!(resolve_model("", &list).as_deref(), Some("qwen3.6:27b"));
        assert_eq!(resolve_model("anything", &[]), None);
    }

    #[test]
    fn an_embedding_model_is_never_picked_for_a_chat() {
        // It would fail every request; better the one model that can answer.
        let list = sized(&[
            ("bge-m3:latest", 20_000_000_000),
            ("llama3.2:3b", 2_020_000_000),
        ]);
        assert_eq!(resolve_model("", &list).as_deref(), Some("llama3.2:3b"));
        // Unless that is genuinely all there is: the caller sees that failure,
        // which beats "no models installed" when some are.
        let only = sized(&[("bge-m3:latest", 20_000_000_000)]);
        assert_eq!(resolve_model("", &only).as_deref(), Some("bge-m3:latest"));
    }

    #[test]
    fn with_no_sizes_the_name_is_all_there_is() {
        let list = installed(&["gpt-4o-mini", "qwen2.5-coder:7b"]);
        assert_eq!(
            resolve_model("", &list).as_deref(),
            Some("qwen2.5-coder:7b")
        );
        assert_eq!(
            resolve_model("", &installed(&["gpt-4o-mini"])).as_deref(),
            Some("gpt-4o-mini")
        );
    }

    #[test]
    fn a_model_that_was_never_pulled_degrades_to_one_that_was() {
        let list = installed(&["llama3:8b"]);
        assert_eq!(resolve_model("gpt-9", &list).as_deref(), Some("llama3:8b"));
    }

    #[test]
    fn json_is_found_inside_whatever_the_model_wrapped_it_in() {
        assert_eq!(extract_json(r#"{"a":1}"#), Some(r#"{"a":1}"#));
        assert_eq!(
            extract_json("Sure! Here you go:\n```json\n{\"a\":1}\n```\nHope this helps!"),
            Some("{\"a\":1}")
        );
        assert_eq!(extract_json("[1, 2, 3]"), Some("[1, 2, 3]"));
        // Nested braces close at the right one.
        assert_eq!(
            extract_json(r#"text {"a":{"b":[1]}} tail"#),
            Some(r#"{"a":{"b":[1]}}"#)
        );
    }

    #[test]
    fn a_brace_inside_a_string_does_not_close_the_object() {
        let raw = r#"{"code":"if (x) { return 1; }","ok":true}"#;
        assert_eq!(extract_json(raw), Some(raw));
        let escaped = r#"{"s":"a \" } b","n":1}"#;
        assert_eq!(extract_json(escaped), Some(escaped));
    }

    #[test]
    fn no_json_at_all_is_none_rather_than_a_panic() {
        assert_eq!(extract_json(""), None);
        assert_eq!(extract_json("I cannot help with that."), None);
        // Truncated output: better none than a half object.
        assert_eq!(extract_json(r#"{"a":1"#), None);
    }

    #[test]
    fn an_ollama_line_carries_its_content_and_an_sse_line_its_delta() {
        assert_eq!(
            parse_stream_line(Provider::Ollama, r#"{"message":{"content":"hi"}}"#).as_deref(),
            Some("hi")
        );
        assert_eq!(
            parse_stream_line(
                Provider::Openai,
                r#"data: {"choices":[{"delta":{"content":"hi"}}]}"#
            )
            .as_deref(),
            Some("hi")
        );
        // Everything that is not content is skipped rather than shown.
        assert_eq!(parse_stream_line(Provider::Openai, "data: [DONE]"), None);
        assert_eq!(parse_stream_line(Provider::Openai, ""), None);
        assert_eq!(parse_stream_line(Provider::Openai, ": keep-alive"), None);
        assert_eq!(
            parse_stream_line(
                Provider::Ollama,
                r#"{"message":{"content":""},"done":true}"#
            ),
            None
        );
        assert_eq!(parse_stream_line(Provider::Ollama, "not json"), None);
    }

    #[test]
    fn the_url_falls_back_to_the_providers_default_and_loses_its_slash() {
        let mut cfg = LlmConfig::default();
        assert_eq!(cfg.url(), DEFAULT_OLLAMA_URL);
        cfg.base_url = "http://box:11434/".to_string();
        assert_eq!(cfg.url(), "http://box:11434");
        cfg.provider = Provider::Openai;
        cfg.base_url = "  ".to_string();
        assert_eq!(cfg.url(), DEFAULT_OPENAI_URL);
    }

    #[test]
    fn the_config_never_carries_the_api_key() {
        let raw = serde_json::to_string(&LlmConfig::default()).unwrap();
        assert!(!raw.contains("key"), "{raw}");
    }
}
