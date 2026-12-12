//! The LLM client against a real HTTP server, because the two wire protocols
//! are the part that cannot be checked by reading the code.

use knock_core::training::llm::{self, ChatOptions, LlmConfig, Message, Provider};
use wiremock::matchers::{body_string_contains, header, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

fn ollama(url: &str, model: &str) -> LlmConfig {
    LlmConfig {
        provider: Provider::Ollama,
        base_url: url.to_string(),
        model: model.to_string(),
        ..LlmConfig::default()
    }
}

/// `/api/tags` as Ollama serves it: a name and a size per model. The size is
/// what decides which model a request falls back to, so the fake carries one.
async fn with_tags(server: &MockServer, names: &[(&str, u64)]) {
    let models: Vec<serde_json::Value> = names
        .iter()
        .map(|(n, size)| serde_json::json!({ "name": n, "size": size }))
        .collect();
    Mock::given(method("GET"))
        .and(path("/api/tags"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "models": models
        })))
        .mount(server)
        .await;
}

#[tokio::test]
async fn an_ollama_turn_is_addressed_to_an_installed_tag() {
    let server = MockServer::start().await;
    with_tags(&server, &[("qwen2.5-coder:7b", 4_700_000_000)]).await;
    Mock::given(method("POST"))
        .and(path("/api/chat"))
        // The configured name has no tag; the request must carry the tag that
        // is really installed, or Ollama answers 404.
        .and(body_string_contains("qwen2.5-coder:7b"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "message": { "role": "assistant", "content": "two pointers" }
        })))
        .mount(&server)
        .await;

    let cfg = ollama(&server.uri(), "qwen2.5-coder");
    let reply = llm::chat(
        &cfg,
        None,
        &[Message::user("which pattern?")],
        &ChatOptions::default(),
    )
    .await
    .unwrap();
    assert_eq!(reply, "two pointers");
}

#[tokio::test]
async fn a_json_reply_survives_the_fences_a_model_wraps_it_in() {
    let server = MockServer::start().await;
    with_tags(&server, &[("llama3:8b", 4_700_000_000)]).await;
    Mock::given(method("POST"))
        .and(path("/api/chat"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "message": {
                "content": "Sure!\n```json\n{\"title\":\"Count Evens\"}\n```\nHope this helps!"
            }
        })))
        .mount(&server)
        .await;

    let cfg = ollama(&server.uri(), "");
    let (parsed, raw) = llm::chat_json::<serde_json::Value>(
        &cfg,
        None,
        &[Message::user("a problem please")],
        &ChatOptions::default(),
    )
    .await
    .unwrap();
    assert_eq!(parsed["title"], "Count Evens");
    assert!(
        raw.contains("```"),
        "the raw reply is kept for a repair turn"
    );
}

#[tokio::test]
async fn an_openai_endpoint_gets_the_key_and_the_response_format() {
    let server = MockServer::start().await;
    Mock::given(method("POST"))
        .and(path("/v1/chat/completions"))
        .and(header("authorization", "Bearer sk-test"))
        .and(body_string_contains("json_object"))
        .respond_with(ResponseTemplate::new(200).set_body_json(serde_json::json!({
            "choices": [{ "message": { "content": "{\"ok\":true}" } }]
        })))
        .mount(&server)
        .await;

    let cfg = LlmConfig {
        provider: Provider::Openai,
        base_url: format!("{}/v1", server.uri()),
        model: "gpt-4o-mini".into(),
        ..LlmConfig::default()
    };
    let (parsed, _) = llm::chat_json::<serde_json::Value>(
        &cfg,
        Some("sk-test"),
        &[Message::user("hi")],
        &ChatOptions::default(),
    )
    .await
    .unwrap();
    assert_eq!(parsed["ok"], true);
}

#[tokio::test]
async fn a_streamed_reply_arrives_token_by_token() {
    let server = MockServer::start().await;
    with_tags(&server, &[("llama3:8b", 4_700_000_000)]).await;
    // Ollama streams NDJSON; the last line carries no content.
    let body = "{\"message\":{\"content\":\"two \"}}\n{\"message\":{\"content\":\"pointers\"}}\n{\"message\":{\"content\":\"\"},\"done\":true}\n";
    Mock::given(method("POST"))
        .and(path("/api/chat"))
        .and(body_string_contains("\"stream\":true"))
        .respond_with(ResponseTemplate::new(200).set_body_string(body))
        .mount(&server)
        .await;

    let cfg = ollama(&server.uri(), "llama3:8b");
    let mut tokens: Vec<String> = Vec::new();
    let whole = llm::chat_stream(
        &cfg,
        None,
        &[Message::user("which pattern?")],
        &ChatOptions::default(),
        |t| tokens.push(t.to_string()),
    )
    .await
    .unwrap();
    assert_eq!(tokens, ["two ", "pointers"]);
    assert_eq!(whole, "two pointers");
}

#[tokio::test]
async fn a_refusal_is_reported_with_what_the_endpoint_said() {
    let server = MockServer::start().await;
    with_tags(&server, &[("llama3:8b", 4_700_000_000)]).await;
    Mock::given(method("POST"))
        .and(path("/api/chat"))
        .respond_with(ResponseTemplate::new(500).set_body_string("model is loading"))
        .mount(&server)
        .await;

    let cfg = ollama(&server.uri(), "llama3:8b");
    let err = llm::chat(&cfg, None, &[Message::user("hi")], &ChatOptions::default())
        .await
        .unwrap_err()
        .to_string();
    assert!(err.contains("500"), "{err}");
    assert!(err.contains("model is loading"), "{err}");
}

#[tokio::test]
async fn an_endpoint_with_no_models_is_a_status_not_a_crash() {
    let server = MockServer::start().await;
    with_tags(&server, &[]).await;
    let status = llm::ping(&ollama(&server.uri(), "qwen2.5-coder"), None).await;
    assert!(!status.ok);
    assert!(status.error.unwrap().contains("no models"));
    assert!(!status.has_key);

    // And an endpoint that is not there at all.
    let dead = llm::ping(&ollama("http://127.0.0.1:1", ""), None).await;
    assert!(!dead.ok);
    assert!(dead.error.is_some());
}

#[tokio::test]
async fn a_model_that_is_not_installed_is_reported_and_substituted() {
    let server = MockServer::start().await;
    // A tiny coding model beside a large general one: size decides, because a
    // 0.5B cannot do the work this trainer asks of a model.
    with_tags(
        &server,
        &[
            ("qwen2.5-coder:0.5b", 400_000_000),
            ("qwen3.6:27b", 17_700_000_000),
            ("nomic-embed-text:latest", 270_000_000),
        ],
    )
    .await;
    let status = llm::ping(&ollama(&server.uri(), "gpt-9"), None).await;
    assert!(status.ok);
    assert_eq!(status.model, "qwen3.6:27b");
    assert!(status.warning.unwrap().contains("not installed"));
    assert_eq!(
        status.models.len(),
        3,
        "the list shown is everything installed"
    );
}
