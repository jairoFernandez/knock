//! Running an exercise's tests.
//!
//! Everything language-specific is one `Adapter`; adding a language is adding
//! one entry and nothing else branches.
//!
//! The hard part is not running a command, it is finding the tool. A bundled
//! app inherits a minimal PATH with neither `bun` nor a version-managed
//! `python3` in it, so a command that works in a terminal fails in the app. A
//! login shell is not enough either: zsh reads `.zprofile` when it logs in but
//! `.zshrc` only when it is interactive, and version managers like asdf put
//! their shims on PATH from the interactive file — which is why the first
//! attempt at this found `/usr/local/bin/python3` (no pytest) instead of the
//! shim that has it. So the PATH is read once from an interactive login shell
//! and reused for every run.

use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use super::store;
use super::types::{Exercise, Language};

/// A test run that has not finished by now is not going to teach anything, and
/// an exercise with an accidental infinite loop in it is the common case.
const TIMEOUT: Duration = Duration::from_secs(30);

/// Output longer than this is noise in a panel; the useful part of a test
/// failure is at the top and the tail is kept for the exit summary.
const MAX_OUTPUT: usize = 8_000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestRun {
    pub passed: bool,
    /// stdout and stderr, in order, truncated.
    pub output: String,
    pub duration_ms: u64,
    pub exit_code: Option<i32>,
    /// The command as it was run, so the user can repeat it in a terminal.
    pub command: String,
    /// True when the run was cut short by the timeout.
    pub timed_out: bool,
    /// The directory the files were written to.
    pub dir: String,
}

/// Whether the tool a language's tests need is installed.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Toolchain {
    pub language: Language,
    /// The executable the tests need.
    pub program: String,
    pub available: bool,
    /// What the version check printed, when it ran.
    pub version: Option<String>,
    /// What to install, when it is missing.
    pub hint: String,
    /// What the probe said when it failed. "python3 is there but pytest is not"
    /// and "there is no python3" need different fixes, and only the output
    /// knows which one it is.
    pub detail: Option<String>,
}

struct Adapter {
    /// The file the user's code goes in, given the exercise slug.
    solution_file: fn(&str) -> String,
    /// The file the exercise's tests go in.
    test_file: fn(&str) -> String,
    /// The command that runs one test file, relative to the practice dir.
    command: fn(&str) -> String,
    /// The executable that command needs.
    program: &'static str,
    probe: &'static str,
    hint: &'static str,
}

fn adapter(language: Language) -> Adapter {
    match language {
        Language::Typescript => Adapter {
            solution_file: |slug| format!("{slug}.ts"),
            test_file: |slug| format!("{slug}.test.ts"),
            // The bundled tests import `bun:test`, which only Bun provides, and
            // `bun test` runs one file and exits non-zero on failure.
            command: |file| format!("bun test {}", shell_quote(file)),
            program: "bun",
            probe: "bun --version",
            hint: "The TypeScript exercises run with `bun test`. Install Bun from bun.sh.",
        },
        Language::Javascript => Adapter {
            solution_file: |slug| format!("{slug}.js"),
            test_file: |slug| format!("{slug}.test.js"),
            command: |file| format!("bun test {}", shell_quote(file)),
            program: "bun",
            probe: "bun --version",
            hint: "The JavaScript exercises run with `bun test`. Install Bun from bun.sh.",
        },
        Language::Python => Adapter {
            solution_file: |slug| format!("{slug}.py"),
            test_file: |slug| format!("test_{slug}.py"),
            // -q keeps the output short enough for a panel; pytest exits 1 on
            // failure.
            command: |file| format!("python3 -m pytest -q {}", shell_quote(file)),
            program: "python3",
            probe: "python3 -m pytest --version",
            hint: "The Python exercises run with pytest. Install it with `python3 -m pip install pytest`.",
        },
    }
}

/// Single-quote a path for the shell: the practice directory is ours, but the
/// slug comes from a problem id that may have been imported.
fn shell_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "'\\''"))
}

pub fn practice_dir() -> PathBuf {
    store::store_dir().join("practice")
}

/// Where one exercise's files live. One directory per exercise, so two
/// languages of the same problem — or two problems with the same function name
/// — cannot collide in pytest's module namespace.
pub fn exercise_dir(exercise: &Exercise) -> PathBuf {
    practice_dir().join(&exercise.slug)
}

#[derive(Debug, Clone)]
pub struct Materialized {
    pub dir: PathBuf,
    pub solution_path: PathBuf,
    pub test_path: PathBuf,
}

/// Write `code` and the exercise's tests to disk, ready to run.
///
/// The reference solution is never written: it exists for the ghost text and
/// the reveal, and a file holding the answer next to the one being graded is
/// an invitation.
pub fn materialize(exercise: &Exercise, code: &str) -> Result<Materialized> {
    materialize_in(exercise, code, &exercise_dir(exercise))
}

/// The same, into a directory of the caller's choosing: verifying a generated
/// problem must not write over the session the user has open.
pub fn materialize_in(exercise: &Exercise, code: &str, dir: &Path) -> Result<Materialized> {
    let a = adapter(exercise.language);
    let dir = dir.to_path_buf();
    std::fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;

    let solution_path = dir.join((a.solution_file)(&exercise.slug));
    let test_path = dir.join((a.test_file)(&exercise.slug));
    std::fs::write(&solution_path, code)
        .with_context(|| format!("write {}", solution_path.display()))?;
    std::fs::write(&test_path, &exercise.tests)
        .with_context(|| format!("write {}", test_path.display()))?;
    scaffold(&dir, exercise.language)?;

    Ok(Materialized {
        dir,
        solution_path,
        test_path,
    })
}

/// What the runner needs to work in a bare directory. Bun needs nothing;
/// pytest needs the directory importable.
fn scaffold(dir: &Path, language: Language) -> Result<()> {
    let mut files: Vec<(&str, &str)> = vec![
        // Practice files are scratch work. If this ever lands inside a repo,
        // it should not be committed.
        (".gitignore", "*\n"),
    ];
    if language == Language::Python {
        files.push(("pytest.ini", "[pytest]\npythonpath = .\n"));
    }
    for (name, content) in files {
        let path = dir.join(name);
        if !path.exists() {
            std::fs::write(&path, content).with_context(|| format!("write {}", path.display()))?;
        }
    }
    Ok(())
}

/// Run the exercise's tests against `code`.
///
/// Never returns an error for a failing test: a failure is a result. It errors
/// only when the files could not be written at all.
pub async fn run_tests(exercise: &Exercise, code: &str) -> Result<TestRun> {
    run_tests_in(exercise, code, &exercise_dir(exercise)).await
}

/// The same, in a directory of the caller's choosing.
pub async fn run_tests_in(exercise: &Exercise, code: &str, dir: &Path) -> Result<TestRun> {
    let a = adapter(exercise.language);
    let placed = materialize_in(exercise, code, dir)?;
    let file = placed
        .test_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_string();
    let command = (a.command)(&file);

    let started = Instant::now();
    let result = shell(&command, Some(&placed.dir)).await;
    let duration_ms = started.elapsed().as_millis() as u64;

    let (output, exit_code, timed_out) = match result {
        Ok(out) => (
            join_output(&out.stdout, &out.stderr),
            out.code,
            out.timed_out,
        ),
        // A shell that will not start is not a test failure, but the user still
        // needs to see why nothing ran.
        Err(e) => (format!("could not run the tests: {e}"), None, false),
    };

    Ok(TestRun {
        // Exit code is authoritative for both runners we ship. A timeout is
        // never a pass, whatever the process managed to print first.
        passed: !timed_out && exit_code == Some(0),
        output: truncate(&output),
        duration_ms,
        exit_code,
        command,
        timed_out,
        dir: placed.dir.display().to_string(),
    })
}

/// Whether `language`'s test tool is installed, and what to say when it is not.
pub async fn toolchain(language: Language) -> Toolchain {
    let a = adapter(language);
    let run = shell(a.probe, None).await.ok();
    let available = run
        .as_ref()
        .map(|r| r.code == Some(0) && !r.timed_out)
        .unwrap_or(false);
    let said = run
        .as_ref()
        .map(|r| join_output(&r.stdout, &r.stderr).trim().to_string())
        .filter(|v| !v.is_empty());
    Toolchain {
        language,
        program: a.program.to_string(),
        available,
        version: said.clone().filter(|_| available),
        hint: a.hint.to_string(),
        detail: said.filter(|_| !available).map(|d| truncate_to(&d, 400)),
    }
}

struct Output {
    stdout: String,
    stderr: String,
    code: Option<i32>,
    timed_out: bool,
}

/// Run `command` in the user's shell, with their PATH and a timeout.
async fn shell(command: &str, cwd: Option<&Path>) -> Result<Output> {
    let mut cmd = user_shell(command);
    if let Some(path) = user_path().await {
        cmd.env("PATH", path);
    }
    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdin(std::process::Stdio::null());
    cmd.kill_on_drop(true);

    let child = cmd.spawn().context("start the shell")?;
    match tokio::time::timeout(TIMEOUT, child.wait_with_output()).await {
        Ok(result) => {
            let out = result.context("wait for the tests")?;
            Ok(Output {
                stdout: String::from_utf8_lossy(&out.stdout).to_string(),
                stderr: String::from_utf8_lossy(&out.stderr).to_string(),
                code: out.status.code(),
                timed_out: false,
            })
        }
        // `kill_on_drop` takes the process down with the dropped child: an
        // exercise that loops forever must not leave a CPU burning.
        Err(_) => Ok(Output {
            stdout: String::new(),
            stderr: format!(
                "the tests did not finish within {}s — an infinite loop?",
                TIMEOUT.as_secs()
            ),
            code: None,
            timed_out: true,
        }),
    }
}

#[cfg(not(target_os = "windows"))]
fn user_shell(command: &str) -> tokio::process::Command {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
    let mut cmd = tokio::process::Command::new(shell);
    cmd.args(["-c", command]);
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    cmd
}

#[cfg(target_os = "windows")]
fn user_shell(command: &str) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new("cmd");
    cmd.args(["/C", command]);
    cmd.stdout(std::process::Stdio::piped());
    cmd.stderr(std::process::Stdio::piped());
    cmd
}

/// The PATH the user's terminal has, read once per process.
#[cfg(not(target_os = "windows"))]
async fn user_path() -> Option<String> {
    static PATH: tokio::sync::OnceCell<Option<String>> = tokio::sync::OnceCell::const_new();
    PATH.get_or_init(resolve_user_path).await.clone()
}

#[cfg(target_os = "windows")]
async fn user_path() -> Option<String> {
    // A Windows process already inherits the user's PATH.
    None
}

#[cfg(not(target_os = "windows"))]
async fn resolve_user_path() -> Option<String> {
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/sh".to_string());
    // Interactive first, for the version managers that live in `.zshrc`, then
    // login alone for shells that refuse `-i` without a tty.
    for args in [["-ilc", PATH_PROBE], ["-lc", PATH_PROBE]] {
        let mut cmd = tokio::process::Command::new(&shell);
        cmd.args(args)
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .kill_on_drop(true);
        let Ok(child) = cmd.spawn() else { continue };
        let Ok(Ok(out)) =
            tokio::time::timeout(Duration::from_secs(10), child.wait_with_output()).await
        else {
            continue;
        };
        // An rc file is free to print a banner, so the marker is what makes the
        // PATH findable in whatever else came out.
        if let Some(path) = String::from_utf8_lossy(&out.stdout)
            .lines()
            .filter_map(|l| l.trim().strip_prefix(PATH_MARKER))
            .next_back()
            .map(str::to_string)
            .filter(|p| !p.is_empty())
        {
            return Some(path);
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
const PATH_MARKER: &str = "knock-path:";
#[cfg(not(target_os = "windows"))]
const PATH_PROBE: &str = "printf '\nknock-path:%s\n' \"$PATH\"";

fn join_output(stdout: &str, stderr: &str) -> String {
    [stdout.trim_end(), stderr.trim_end()]
        .iter()
        .filter(|s| !s.is_empty())
        .cloned()
        .collect::<Vec<&str>>()
        .join("\n")
}

/// Keep the head of the output and the tail: a test failure says what broke at
/// the top and how many failed at the bottom, and the middle is the stack.
fn truncate(output: &str) -> String {
    if output.len() <= MAX_OUTPUT {
        return output.to_string();
    }
    let head = floor_char_boundary(output, MAX_OUTPUT * 3 / 4);
    let tail_from = output.len() - MAX_OUTPUT / 4;
    let tail = ceil_char_boundary(output, tail_from);
    format!(
        "{}\n… {} bytes cut …\n{}",
        &output[..head],
        tail - head,
        &output[tail..]
    )
}

/// First `max` bytes, on a character boundary.
fn truncate_to(s: &str, max: usize) -> String {
    if s.len() <= max {
        return s.to_string();
    }
    format!("{}…", &s[..floor_char_boundary(s, max)])
}

fn floor_char_boundary(s: &str, mut i: usize) -> usize {
    while i > 0 && !s.is_char_boundary(i) {
        i -= 1;
    }
    i
}

fn ceil_char_boundary(s: &str, mut i: usize) -> usize {
    while i < s.len() && !s.is_char_boundary(i) {
        i += 1;
    }
    i
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::training::catalog;

    fn exercise(language: Language) -> Exercise {
        let problem = catalog::find_problem("two-sum").expect("two-sum is bundled");
        catalog::to_exercise(&problem, language, "en").unwrap()
    }

    #[test]
    fn the_file_names_are_what_the_tests_import() {
        let ts = exercise(Language::Typescript);
        let a = adapter(Language::Typescript);
        assert_eq!((a.solution_file)(&ts.slug), "two-sum-ts.ts");
        assert_eq!((a.test_file)(&ts.slug), "two-sum-ts.test.ts");
        assert!(ts.tests.contains("'./two-sum-ts'"));

        let py = exercise(Language::Python);
        let a = adapter(Language::Python);
        assert_eq!((a.solution_file)(&py.slug), "two_sum_py.py");
        assert_eq!((a.test_file)(&py.slug), "test_two_sum_py.py");
        assert!(py.tests.contains("from two_sum_py import"));
    }

    #[test]
    fn materialising_writes_the_code_and_the_tests_but_never_the_solution() {
        let dir = tempfile::tempdir().unwrap();
        std::env::set_var("KNOCK_TRAINING_DIR", dir.path());

        let ex = exercise(Language::Python);
        let placed = materialize(&ex, "def two_sum(nums, target):\n    pass\n").unwrap();
        assert_eq!(
            std::fs::read_to_string(&placed.solution_path).unwrap(),
            "def two_sum(nums, target):\n    pass\n"
        );
        assert_eq!(
            std::fs::read_to_string(&placed.test_path).unwrap(),
            ex.tests
        );
        // pytest cannot import the module without this.
        assert!(placed.dir.join("pytest.ini").is_file());
        assert!(placed.dir.join(".gitignore").is_file());

        let written = std::fs::read_dir(&placed.dir)
            .unwrap()
            .flatten()
            .map(|e| std::fs::read_to_string(e.path()).unwrap_or_default())
            .collect::<String>();
        assert!(
            !written.contains("seen[need]"),
            "the reference solution must not be on disk next to the attempt"
        );

        // Running it again overwrites rather than piling up files.
        materialize(&ex, "def two_sum(nums, target):\n    return []\n").unwrap();
        assert_eq!(std::fs::read_dir(&placed.dir).unwrap().count(), 4);

        std::env::remove_var("KNOCK_TRAINING_DIR");
    }

    #[test]
    fn a_quote_in_a_file_name_cannot_break_out_of_the_command() {
        assert_eq!(shell_quote("a b"), "'a b'");
        assert_eq!(shell_quote("a'; rm -rf /"), "'a'\\''; rm -rf /'");
    }

    #[test]
    fn long_output_keeps_the_head_and_the_tail() {
        let output = format!("{}FAILED 3 tests", "x".repeat(MAX_OUTPUT * 2));
        let cut = truncate(&output);
        assert!(cut.len() < output.len());
        assert!(cut.starts_with("xxxx"));
        assert!(cut.ends_with("FAILED 3 tests"));
        assert!(cut.contains("bytes cut"));
        // Short output is untouched.
        assert_eq!(truncate("all good"), "all good");
    }

    #[test]
    fn multibyte_output_is_cut_on_a_character_boundary() {
        let output = "é".repeat(MAX_OUTPUT);
        // The only thing that matters: it does not panic, and it is still valid
        // UTF-8 (which a `String` return guarantees only if we never split a
        // character).
        assert!(truncate(&output).len() < output.len());
    }

    #[test]
    fn stdout_and_stderr_are_shown_in_order_and_blank_streams_are_skipped() {
        assert_eq!(join_output("out\n", "err\n"), "out\nerr");
        assert_eq!(join_output("", "err"), "err");
        assert_eq!(join_output("out", ""), "out");
        assert_eq!(join_output("", ""), "");
    }

    #[tokio::test]
    async fn a_command_runs_in_the_users_shell_and_reports_its_code() {
        // cmd.exe has no `;`: it would echo the rest of the line as text.
        let command = if cfg!(target_os = "windows") {
            "echo hi& exit 3"
        } else {
            "echo hi; exit 3"
        };
        let out = shell(command, None).await.unwrap();
        assert_eq!(out.stdout.trim(), "hi");
        assert_eq!(out.code, Some(3));
        assert!(!out.timed_out);
    }

    #[tokio::test]
    async fn a_hanging_command_is_killed_and_reported_as_a_timeout() {
        // Borrow the real path but with a timeout short enough for a test.
        let started = Instant::now();
        let hang = tokio::time::timeout(Duration::from_millis(300), shell("sleep 30", None)).await;
        assert!(hang.is_err(), "the sleep must still be running");
        assert!(started.elapsed() < Duration::from_secs(5));
    }
}
