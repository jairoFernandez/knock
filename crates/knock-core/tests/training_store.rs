//! End-to-end over the real store: the path the Train view actually takes,
//! with `KNOCK_TRAINING_DIR` pointed at a temporary directory.
//!
//! One test, run serially on purpose: the store is global state (an env var and
//! a directory), and two tests racing on it would pass or fail by scheduling.

use knock_core::training::{self, store, types::Metrics, FinishedSession, Language, Mode};

#[test]
fn the_store_behaves_through_the_commands_the_ui_calls() {
    let dir = tempfile::tempdir().unwrap();
    std::env::set_var("KNOCK_TRAINING_DIR", dir.path());
    assert_eq!(store::store_dir(), dir.path());

    a_session_is_recorded_and_shows_up_everywhere_it_should(dir.path());
    the_payloads_cross_to_the_ui_in_camel_case();

    std::env::remove_var("KNOCK_TRAINING_DIR");
}

fn a_session_is_recorded_and_shows_up_everywhere_it_should(dir: &std::path::Path) {
    let now = 1_765_000_000_000i64;

    // A fresh install: the catalogue is there, the history is not.
    let before = training::overview(now);
    assert!(before.problems.len() >= 13);
    assert!(before.problems.iter().all(|p| p.progress.is_none()));
    assert_eq!(before.stats.total_sessions, 0);
    assert_eq!(before.streaks.current, 0);
    assert!(!before.goal.met);
    assert_eq!(before.activity.len(), 30);

    // The exercise the UI asks for when a session starts.
    let exercise =
        knock_core::training::catalog::exercise_for("two-sum", Language::Typescript, "en").unwrap();
    assert!(!exercise.solution.is_empty());
    assert!(!exercise.tests.contains("SLUG"));

    let after = training::record_session(
        FinishedSession {
            problem_id: "two-sum".into(),
            language: Language::Typescript,
            mode: Mode::TypingTarget,
            started_at: now - 300_000,
            duration_ms: 300_000,
            metrics: Metrics {
                typed_chars: 240,
                errors: 10,
                blocked: 11,
                hints_used: 0,
                active_ms: 120_000,
                wpm: 24,
                accuracy: 0.96,
                test_runs: 0,
                passed: true,
            },
        },
        now,
    )
    .unwrap();

    // Stats, streak, goal and the catalogue all move together.
    assert_eq!(after.stats.total_sessions, 1);
    assert_eq!(after.stats.avg_wpm, 24);
    assert_eq!(after.stats.best_wpm, 24);
    assert_eq!(after.stats.pass_rate, 1.0);
    assert_eq!(after.streaks.current, 1);
    assert!(after.streaks.practised_today);
    assert!(
        after.goal.met,
        "five minutes short of the goal, but one problem is enough"
    );

    let two_sum = after
        .problems
        .iter()
        .find(|p| p.id == "two-sum")
        .expect("two-sum is bundled");
    let progress = two_sum.progress.as_ref().expect("it was just practised");
    assert!(progress.solved);
    assert_eq!(progress.attempts, 1);
    assert_eq!(progress.best_wpm, Some(24));

    let arrays = after
        .pattern_progress
        .iter()
        .find(|p| p.pattern == "arrays-hashing")
        .unwrap();
    assert_eq!(arrays.solved, 1);

    // It is on disk, readable by anything else that opens the file.
    let raw = std::fs::read_to_string(dir.join("history.json")).unwrap();
    assert!(raw.contains("two-sum"));
    assert_eq!(store::read_history().len(), 1);

    // Settings round-trip through the same directory.
    let mut settings = store::read_settings();
    settings.language = Language::Python;
    settings.goal.minutes = 45;
    store::write_settings(&settings).unwrap();
    let reread = store::read_settings();
    assert_eq!(reread.language, Language::Python);
    assert_eq!(reread.goal.minutes, 45);
    assert_eq!(
        training::overview(now).goal.goal.minutes,
        45,
        "the overview reads the goal the user set, not the default"
    );

    // Clearing the history leaves the catalogue alone.
    store::clear_history().unwrap();
    let cleared = training::overview(now);
    assert_eq!(cleared.stats.total_sessions, 0);
    assert!(cleared.problems.len() >= 13);
}

/// The field names the UI reads. Rust renames them on the way out, so a
/// rename here is silent until something is blank on screen; this is the pin.
fn the_payloads_cross_to_the_ui_in_camel_case() {
    let overview = serde_json::to_value(training::overview(0)).unwrap();
    for key in [
        "settings",
        "patterns",
        "problems",
        "patternProgress",
        "stats",
        "streaks",
        "goal",
        "activity",
        "weakTopics",
    ] {
        assert!(overview.get(key).is_some(), "overview is missing {key}");
    }
    for key in [
        "totalSessions",
        "avgWpm",
        "bestWpm",
        "passRate",
        "weakestTopics",
    ] {
        assert!(
            overview["stats"].get(key).is_some(),
            "stats is missing {key}"
        );
    }
    for key in [
        "current",
        "best",
        "lastPracticeDay",
        "practisedToday",
        "totalDays",
    ] {
        assert!(
            overview["streaks"].get(key).is_some(),
            "streaks is missing {key}"
        );
    }
    for key in ["problemsMet", "minutesMet", "met", "percent"] {
        assert!(overview["goal"].get(key).is_some(), "goal is missing {key}");
    }
    let problem = &overview["problems"][0];
    for key in [
        "id",
        "title",
        "difficulty",
        "topics",
        "languages",
        "hasHint",
        "lessonId",
    ] {
        assert!(
            problem.get(key).is_some(),
            "problem summary is missing {key}"
        );
    }

    let exercise = serde_json::to_value(
        knock_core::training::catalog::exercise_for("two-sum", Language::Typescript, "en").unwrap(),
    )
    .unwrap();
    for key in [
        "problemId",
        "starter",
        "solution",
        "tests",
        "slug",
        "translated",
    ] {
        assert!(exercise.get(key).is_some(), "exercise is missing {key}");
    }

    let lesson = serde_json::to_value(
        knock_core::training::catalog::find_lesson("big-o").expect("big-o is bundled"),
    )
    .unwrap();
    for key in [
        "id", "category", "title", "summary", "sections", "code", "view",
    ] {
        assert!(lesson.get(key).is_some(), "lesson is missing {key}");
    }
    assert!(lesson["sections"][0].get("heading").is_some());
}
