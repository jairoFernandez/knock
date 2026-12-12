//! The two-sided check that separates a usable exercise from a plausible one:
//! the tests must pass against the reference solution and fail against the
//! starter. Run for real, in a temporary store.
//!
//! Skipped when the language's tool is not installed — a machine without Bun
//! should report "not installed" rather than a failing suite.

use knock_core::training::{catalog, runner, store, types::Language};

async fn verify(language: Language, dir: &std::path::Path) {
    let tool = runner::toolchain(language).await;
    if !tool.available {
        eprintln!(
            "skipping {}: {} is not installed",
            language.id(),
            tool.program
        );
        return;
    }

    let problem = catalog::find_problem("two-sum").expect("two-sum is bundled");
    let exercise = catalog::to_exercise(&problem, language, "en").unwrap();

    let passing = runner::run_tests(&exercise, &exercise.solution)
        .await
        .unwrap();
    assert!(
        passing.passed,
        "the reference solution must pass its own tests ({}):\n{}\n{}",
        language.id(),
        passing.command,
        passing.output
    );
    assert_eq!(passing.exit_code, Some(0));
    assert!(!passing.timed_out);

    let failing = runner::run_tests(&exercise, &exercise.starter)
        .await
        .unwrap();
    assert!(
        !failing.passed,
        "the starter must fail, or there is nothing to solve ({})",
        language.id()
    );
    assert!(!failing.output.is_empty(), "a failure has to say something");

    // The files are where the UI says they are, and the answer is not with them.
    assert!(dir.join("practice").join(&exercise.slug).is_dir());
    assert_eq!(
        runner::exercise_dir(&exercise).display().to_string(),
        failing.dir
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn the_bundled_exercises_pass_their_own_tests_and_their_starters_do_not() {
    let tmp = tempfile::tempdir().unwrap();
    std::env::set_var("KNOCK_TRAINING_DIR", tmp.path());
    assert_eq!(store::store_dir(), tmp.path());

    verify(Language::Typescript, tmp.path()).await;
    verify(Language::Python, tmp.path()).await;

    // A language nothing is implemented in is a missing tool, not a panic.
    let js = runner::toolchain(Language::Javascript).await;
    assert_eq!(js.program, "bun");

    std::env::remove_var("KNOCK_TRAINING_DIR");
}
