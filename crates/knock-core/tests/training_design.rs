//! A generated design brief, taken through the check that decides whether it is
//! worth practising: its own notes have to score against its own rubric, and a
//! deliberately vague answer has to fail it.
//!
//! This is the design half of what the problem generator does with tests. There
//! is no runner to appeal to here, so the model is asked to judge twice and the
//! two scores have to straddle the rubric. The grader is faked with a mock
//! server — what is under test is the arithmetic and the decision, not a model.

use knock_core::training::design::{self, DesignRequest};
use knock_core::training::llm::{LlmConfig, Provider};
use knock_core::training::types::Difficulty;
use knock_core::training::{catalog, store};
use serde_json::{json, Value};
use wiremock::matchers::{body_string_contains, method, path};
use wiremock::{Mock, MockServer, ResponseTemplate};

/// The marker that tells the fake grader which answer it is looking at. A real
/// grader reads the prose; this one only has to tell the two calls apart.
const REFERENCE_MARK: &str = "MARKER-REFERENCE-NOTES";

fn authored_brief() -> Value {
    json!({
        "title": "Notification service",
        "scenario": "Every service in your product sends its own email, nobody can tell what was sent to whom, and marketing has started asking for push. You are two engineers and you own whatever you build for the next two years.",
        "requirements": [
            "Send a notification by email, push or SMS from one API.",
            "Retry a provider failure without sending twice.",
            "Let a person see what was sent to them and when."
        ],
        "constraints": [
            "200,000 notifications a day, bursty: a campaign sends 50,000 in ten minutes.",
            "Two engineers, and no new datastore beyond the two you run.",
            "A duplicate notification is worse than a late one."
        ],
        "rubric": [
            { "id": "api-surface", "title": "The API", "detail": "What a caller sends and what it gets back." },
            { "id": "channels", "title": "Channel fan-out", "detail": "How one request becomes sends on three channels." },
            { "id": "idempotency", "title": "Not sending twice", "detail": "The key, and what a retry does." },
            { "id": "bursts", "title": "The campaign burst", "detail": "What absorbs 50,000 in ten minutes." },
            { "id": "audit", "title": "What was sent", "detail": "The record, and how long it is kept." }
        ],
        "reference": format!("{REFERENCE_MARK}\n\n{}", "Notes on what a strong answer decides at each point: the API, the fan-out, the idempotency key, the queue that absorbs a burst and the audit trail. ".repeat(6)),
        "topics": ["queues", "idempotency"]
    })
}

/// A grade naming every rubric point with one verdict.
fn graded(verdict: &str) -> Value {
    let items: Vec<Value> = ["api-surface", "channels", "idempotency", "bursts", "audit"]
        .iter()
        .map(|id| json!({ "id": id, "verdict": verdict, "comment": "judged by the fake" }))
        .collect();
    json!({
        "items": items,
        "strengths": ["something"],
        "gaps": ["something else"],
        "questions": ["and then?"],
        "summary": "a fake grade"
    })
}

fn ollama_reply(body: &Value) -> ResponseTemplate {
    ResponseTemplate::new(200).set_body_json(json!({
        "message": { "role": "assistant", "content": body.to_string() }
    }))
}

async fn tags(server: &MockServer) {
    Mock::given(method("GET"))
        .and(path("/api/tags"))
        .respond_with(ResponseTemplate::new(200).set_body_json(json!({
            "models": [{ "name": "fake:7b", "size": 7_000_000_000u64 }]
        })))
        .mount(server)
        .await;
}

/// Point the store's settings at the fake endpoint, the way the Studio would.
fn point_at(server: &MockServer) {
    let mut settings = store::read_settings();
    settings.llm = LlmConfig {
        provider: Provider::Ollama,
        base_url: server.uri(),
        model: "fake:7b".to_string(),
        ..LlmConfig::default()
    };
    store::write_settings(&settings).unwrap();
}

fn request() -> DesignRequest {
    DesignRequest {
        topic: "a notification service".into(),
        category: "system-design".into(),
        difficulty: Some(Difficulty::Medium),
    }
}

/// Both halves share `KNOCK_TRAINING_DIR`, and two tests in one binary run at
/// the same time, so they live in one test.
#[tokio::test(flavor = "multi_thread")]
async fn a_generated_brief_is_only_kept_when_its_rubric_judges_something() {
    let tmp = tempfile::tempdir().unwrap();
    std::env::set_var("KNOCK_TRAINING_DIR", tmp.path());

    a_rubric_that_separates_the_notes_from_hand_waving_is_kept().await;
    store::delete_design("gen-notification-service-0").ok();
    a_rubric_that_passes_hand_waving_is_thrown_away(tmp.path()).await;

    std::env::remove_var("KNOCK_TRAINING_DIR");
}

async fn a_rubric_that_separates_the_notes_from_hand_waving_is_kept() {
    let server = MockServer::start().await;
    tags(&server).await;
    point_at(&server);

    Mock::given(method("POST"))
        .and(path("/api/chat"))
        .and(body_string_contains("Write a design practice brief"))
        .respond_with(ollama_reply(&authored_brief()))
        .mount(&server)
        .await;
    // The brief's own notes cover every point…
    Mock::given(method("POST"))
        .and(path("/api/chat"))
        .and(body_string_contains(REFERENCE_MARK))
        .respond_with(ollama_reply(&graded("covered")))
        .mount(&server)
        .await;
    // …and "load balancer, database, cache" covers none.
    Mock::given(method("POST"))
        .and(path("/api/chat"))
        .and(body_string_contains("Put a load balancer in front"))
        .respond_with(ollama_reply(&graded("missing")))
        .mount(&server)
        .await;

    let mut stages: Vec<String> = Vec::new();
    let brief = design::generate_design(&request(), 0, |p| stages.push(p.stage.clone()))
        .await
        .expect("a brief whose rubric discriminates is kept");

    assert_eq!(brief.title, "Notification service");
    assert_eq!(brief.rubric.len(), 5);
    assert_eq!(brief.source, "generated");
    assert!(
        stages.contains(&"verifying".to_string()) && stages.contains(&"saved".to_string()),
        "the brief is graded before it is saved: {stages:?}"
    );

    // It is in the store, and the catalogue picks it up beside the bundled set.
    let listed = catalog::all_designs();
    assert!(
        listed.iter().any(|b| b.id == brief.id),
        "the generated brief joins the catalogue"
    );
    assert!(
        listed.len() > catalog::bundled_designs().len(),
        "the bundled briefs are still there too"
    );
}

async fn a_rubric_that_passes_hand_waving_is_thrown_away(store_dir: &std::path::Path) {
    let server = MockServer::start().await;
    tags(&server).await;
    point_at(&server);

    Mock::given(method("POST"))
        .and(path("/api/chat"))
        .and(body_string_contains("Write a design practice brief"))
        .respond_with(ollama_reply(&authored_brief()))
        .mount(&server)
        .await;
    Mock::given(method("POST"))
        .and(path("/api/chat"))
        .and(body_string_contains(REFERENCE_MARK))
        .respond_with(ollama_reply(&graded("covered")))
        .mount(&server)
        .await;
    // This is the failure worth catching: a rubric so loose that naming a few
    // tools passes every point. Nothing about the brief looks wrong; it just
    // cannot tell an answer from a shrug.
    Mock::given(method("POST"))
        .and(path("/api/chat"))
        .and(body_string_contains("Put a load balancer in front"))
        .respond_with(ollama_reply(&graded("covered")))
        .mount(&server)
        .await;

    let mut stages: Vec<String> = Vec::new();
    let err = design::generate_design(&request(), 0, |p| stages.push(p.stage.clone()))
        .await
        .expect_err("a rubric that passes hand-waving is not a brief");

    let message = err.to_string();
    assert!(
        message.contains("vague answer") && message.contains("100"),
        "the complaint says what happened: {message}"
    );
    assert_eq!(
        stages.last().map(String::as_str),
        Some("rejected"),
        "{stages:?}"
    );
    assert_eq!(
        stages.iter().filter(|s| *s == "verifying").count(),
        design::MAX_DESIGN_ATTEMPTS as usize,
        "every attempt is verified before it is given up on"
    );

    let kept = std::fs::read_dir(store_dir.join("designs"))
        .map(|d| d.flatten().count())
        .unwrap_or(0);
    assert_eq!(kept, 0, "nothing was written to the store");
}

/// The same path against a model that is really running. Not part of the suite:
/// `cargo test -p knock-core --test training_design -- --ignored --nocapture`
/// after `ollama serve`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local LLM endpoint and several minutes"]
async fn a_real_model_tells_a_design_from_a_shrug() {
    let brief = catalog::bundled_designs()
        .into_iter()
        .find(|b| b.id == "rate-limiter")
        .expect("the rate limiter is bundled");

    let shrug = "I would put a load balancer in front and add a cache. Then scale horizontally and add monitoring so we know if it breaks.";
    let graded_shrug = design::grade(&brief, shrug, "en").await.unwrap();
    let graded_notes = design::grade(&brief, &brief.reference, "en").await.unwrap();

    println!(
        "shrug {} / notes {} — {}",
        graded_shrug.score, graded_notes.score, graded_notes.summary
    );
    for item in &graded_notes.items {
        println!("  {:?} {} — {}", item.verdict, item.title, item.comment);
    }
    assert!(
        graded_notes.score > graded_shrug.score + 20,
        "the reference notes must beat hand-waving by a wide margin"
    );
    assert_eq!(graded_notes.items.len(), brief.rubric.len());
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local LLM endpoint and several minutes"]
async fn a_real_model_writes_a_brief_that_passes_its_own_check() {
    let tmp = tempfile::tempdir().unwrap();
    std::env::set_var("KNOCK_TRAINING_DIR", tmp.path());
    // Whatever the environment names, or the client's own defaults: the point
    // of this test is that the endpoint is a real one.
    let settings = store::Settings {
        llm: LlmConfig {
            base_url: std::env::var("KNOCK_LLM_URL").unwrap_or_default(),
            model: std::env::var("KNOCK_LLM_MODEL").unwrap_or_default(),
            ..LlmConfig::default()
        },
        ..store::Settings::default()
    };
    store::write_settings(&settings).unwrap();

    let req = DesignRequest {
        topic: "a service that schedules and sends reminders".into(),
        category: "system-design".into(),
        difficulty: Some(Difficulty::Medium),
    };
    let brief = design::generate_design(&req, 1_700_000_000_000, |p| {
        println!("[{}] attempt {} — {}", p.stage, p.attempt, p.detail);
    })
    .await
    .unwrap();

    println!("\n{}\n{}", brief.title, brief.scenario);
    for item in &brief.rubric {
        println!("  - {} — {}", item.title, item.detail);
    }
    assert!((4..=8).contains(&brief.rubric.len()));
    std::env::remove_var("KNOCK_TRAINING_DIR");
}
