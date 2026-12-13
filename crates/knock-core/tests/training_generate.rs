//! A model reply, with the mistakes models actually make, taken all the way to
//! a verified problem — no model involved, but the tests are really run.
//!
//! This is the claim phase 3 rests on: nothing is saved until its tests pass
//! against the solution and fail against the starter. The mechanical repairs
//! (export the entry point, drop the test-runner import, bind the SLUG) have to
//! be enough to make a sloppy-but-correct reply runnable.
//!
//! Skipped per language when its tool is not installed.

use knock_core::training::generate::{self, GenerateOptions};
use knock_core::training::types::{Difficulty, Language};
use knock_core::training::{runner, store};

/// What a small model returns on a good day: right logic, wrong packaging.
/// The entry point is not exported, the solution drags `bun:test` in with it,
/// and the test file imports a filename the model invented.
fn sloppy_reply() -> serde_json::Value {
    serde_json::json!({
        "title": "Count Evens",
        "prompt": "Return how many of the numbers are even.",
        "topics": ["Arrays", "counting"],
        "hint": "one pass is enough",
        "entry_point": "countEvens",
        "implementations": {
            "typescript": {
                "starter": "function countEvens(xs: number[]): number {\n  return 0;\n}\n",
                "solution": "import { expect, test } from 'bun:test';\nfunction countEvens(xs: number[]): number {\n  return xs.filter((x) => x % 2 === 0).length;\n}\n",
                "tests": "import { expect, test } from 'bun:test';\nimport { countEvens } from './count-evens';\n\ntest('counts the even numbers', () => {\n  expect(countEvens([1, 2, 3, 4])).toBe(2);\n});\n\ntest('an empty list has none', () => {\n  expect(countEvens([])).toBe(0);\n});\n\ntest('odd numbers only', () => {\n  expect(countEvens([1, 3])).toBe(0);\n});\n",
            },
            "python": {
                "starter": "def count_evens(xs):\n    return 0\n",
                "solution": "import pytest\n\ndef count_evens(xs):\n    return len([x for x in xs if x % 2 == 0])\n",
                "tests": "from count_evens import count_evens\n\ndef test_counts_the_even_numbers():\n    assert count_evens([1, 2, 3, 4]) == 2\n\ndef test_an_empty_list_has_none():\n    assert count_evens([]) == 0\n",
            },
        },
    })
}

/// Both halves live in one test: they share `KNOCK_TRAINING_DIR`, and two
/// tests in one binary run at the same time, so setting it twice would have
/// them reading each other's store.
#[tokio::test(flavor = "multi_thread")]
async fn generated_problems_are_verified_before_they_are_kept() {
    let tmp = tempfile::tempdir().unwrap();
    std::env::set_var("KNOCK_TRAINING_DIR", tmp.path());

    a_sloppy_reply_is_repaired_into_something_that_runs(tmp.path()).await;
    a_starter_that_already_passes_is_turned_away().await;

    std::env::remove_var("KNOCK_TRAINING_DIR");
}

async fn a_sloppy_reply_is_repaired_into_something_that_runs(store_dir: &std::path::Path) {
    let tmp = store_dir;

    let mut languages = Vec::new();
    for language in [Language::Typescript, Language::Python] {
        let tool = runner::toolchain(language).await;
        if tool.available {
            languages.push(language);
        } else {
            eprintln!(
                "skipping {}: {} is not installed",
                language.id(),
                tool.program
            );
        }
    }

    let opts = GenerateOptions {
        pattern: Some("arrays-hashing".into()),
        difficulty: Difficulty::Easy,
        languages: vec![Language::Typescript, Language::Python],
        count: 1,
        from_prompt: None,
    };
    let problem = generate::normalize(&sloppy_reply(), &opts, 1_700_000_000_000).unwrap();

    // The repairs happened before anything ran.
    let ts = &problem.implementations["typescript"];
    assert!(ts.solution.starts_with("export function countEvens"));
    assert!(
        !ts.solution.contains("bun:test"),
        "the runner is out of the module"
    );
    assert!(
        ts.tests.contains("'./SLUG'"),
        "the import is bound to the slug"
    );
    assert!(problem.implementations["python"]
        .tests
        .contains("from SLUG import"));

    if languages.is_empty() {
        eprintln!("no toolchain available; the verification half of this test is skipped");
        return;
    }

    let results = generate::verify(&problem, &languages).await;
    assert_eq!(results.len(), languages.len());
    for result in &results {
        assert!(
            result.ok,
            "{} should verify: solution passes {}, starter fails {} — {}",
            result.language.id(),
            result.solution_passes,
            result.starter_fails,
            result.detail.clone().unwrap_or_default()
        );
    }
    assert_eq!(generate::verified_languages(&results), languages);

    // Verification cleans up after itself and never touches the practice
    // directory the user's own session works in.
    assert!(!tmp.join("practice").exists());
    let leftovers = std::fs::read_dir(tmp.join("verify"))
        .map(|entries| entries.count())
        .unwrap_or(0);
    assert_eq!(leftovers, 0, "scratch directories are removed");

    // A saved problem is in the catalogue the UI reads.
    store::save_problem(&problem).unwrap();
    let found = knock_core::training::catalog::find_problem(&problem.id);
    assert_eq!(found.map(|p| p.title), Some("Count Evens".to_string()));
}

async fn a_starter_that_already_passes_is_turned_away() {
    let tool = runner::toolchain(Language::Typescript).await;
    if !tool.available {
        eprintln!("skipping: bun is not installed");
        return;
    }

    let mut raw = sloppy_reply();
    // The classic broken exercise: the starter is the solution.
    raw["implementations"]["typescript"]["starter"] =
        raw["implementations"]["typescript"]["solution"].clone();
    let opts = GenerateOptions {
        pattern: None,
        difficulty: Difficulty::Easy,
        languages: vec![Language::Typescript],
        count: 1,
        from_prompt: None,
    };
    let problem = generate::normalize(&raw, &opts, 1).unwrap();

    let results = generate::verify(&problem, &[Language::Typescript]).await;
    assert!(!results[0].ok);
    assert!(results[0].solution_passes);
    assert!(!results[0].starter_fails);
    assert!(results[0]
        .detail
        .as_deref()
        .unwrap()
        .contains("asks for nothing"));
    assert!(generate::verified_languages(&results).is_empty());
}

/// The whole phase, against a real model: ask, repair if needed, run the tests
/// both ways, save. Ignored by default because it needs a model running and
/// takes minutes; run it with `cargo test -p knock-core --test
/// training_generate -- --ignored --nocapture` after `ollama serve`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local LLM endpoint and several minutes"]
async fn a_real_model_produces_a_problem_that_verifies() {
    let tmp = tempfile::tempdir().unwrap();
    std::env::set_var("KNOCK_TRAINING_DIR", tmp.path());

    let status = knock_core::training::llm::ping(&store::read_settings().llm, None).await;
    assert!(status.ok, "no model to ask: {:?}", status.error);
    eprintln!("asking {} at {}", status.model, status.url);

    let opts = GenerateOptions {
        pattern: Some("arrays-hashing".into()),
        difficulty: Difficulty::Easy,
        languages: vec![Language::Typescript],
        count: 1,
        from_prompt: None,
    };
    let report = generate::generate_problems(&opts, 1_700_000_000_000, |p| {
        eprintln!("  [{}/{}] {} — {}", p.index, p.total, p.stage, p.detail);
    })
    .await
    .unwrap();

    assert!(
        !report.saved.is_empty(),
        "nothing verified: {} — {:?}",
        report.cause,
        report.rejected
    );
    let saved = &report.saved[0];
    eprintln!("saved \"{}\" ({:?})", saved.title, saved.languages);
    let problem = knock_core::training::catalog::find_problem(&saved.id).unwrap();
    assert_eq!(problem.source, "generated");
    assert!(problem.supports(Language::Typescript));

    std::env::remove_var("KNOCK_TRAINING_DIR");
}

/// The coach against a real model, including the streaming: chunk boundaries
/// are the part a mock cannot reproduce faithfully. Ignored for the same
/// reason as the test above.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local LLM endpoint"]
async fn a_real_model_streams_an_answer_about_the_exercise() {
    use knock_core::training::coach::{self, CoachContext, Turn};

    let context = CoachContext {
        problem_id: Some("two-sum".into()),
        language: Some(Language::Typescript),
        code: Some("export function twoSum(nums: number[], target: number) {\n".into()),
        locale: Some("en".into()),
    };
    let history = vec![Turn {
        role: "user".into(),
        content: "In one sentence: what makes the hash-map version O(n)?".into(),
    }];

    let mut chunks = 0usize;
    let reply = coach::ask(&history, &context, |_| chunks += 1)
        .await
        .unwrap();
    eprintln!("{chunks} chunks, {} chars:\n{reply}", reply.len());
    assert!(!reply.trim().is_empty(), "the coach said nothing");
    assert!(chunks > 1, "the reply did not arrive in pieces");
}

/// The other half of what the Studio offers: a lesson, written by a real model
/// and checked the same way the app checks it. Run with
/// `cargo test -p knock-core --test training_generate -- --ignored --nocapture`.
#[tokio::test(flavor = "multi_thread")]
#[ignore = "needs a local LLM endpoint and several minutes"]
async fn a_real_model_writes_a_lesson_about_a_technique() {
    let req = generate::LessonRequest {
        topic: "Kadane's algorithm for the maximum subarray".to_string(),
        category: "concepts".to_string(),
        pattern: None,
    };
    let lesson = generate::generate_lesson(&req, 1_700_000_000_000, |p| {
        eprintln!("[{}] attempt {} — {}", p.stage, p.attempt, p.detail);
    })
    .await
    .unwrap();

    eprintln!("\n{} — {}", lesson.title, lesson.summary);
    for section in &lesson.sections {
        eprintln!("  ## {} ({} chars)", section.heading, section.body.len());
    }
    eprintln!("  code: {:?}", lesson.code.keys().collect::<Vec<_>>());
    assert!(lesson.sections.len() >= 3);
    assert!(!lesson.code.is_empty(), "a lesson carries reference code");
}
