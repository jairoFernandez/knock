//! Writing new problems with a model, and refusing to save the ones that do
//! not work.
//!
//! The important part is not the prompt: it is that every generated problem has
//! its tests **actually run** before it is kept — against the reference
//! solution (must pass) and against the starter (must fail). A model will
//! happily emit tests that do not compile, assert the wrong answer, or pass
//! against an empty function, and none of that is visible to a static check.
//! The failure would otherwise land in the middle of a practice session.
//!
//! When something is wrong, the model is shown its own reply and the exact
//! complaint, and asked to fix it. A repair converges where a blind retry just
//! reproduces the same mistake.

use anyhow::{bail, Result};
use indexmap::IndexMap;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::path::PathBuf;
use std::sync::OnceLock;

use super::catalog;
use super::llm::{self, ChatOptions, LlmConfig, Message};
use super::runner;
use super::store;
use super::types::{Difficulty, Implementation, Language, Problem};

/// Attempts per problem. Higher than a blind retry would justify, because
/// every attempt after the first is a repair: the model sees its previous
/// output and the exact failure, so the attempts actually converge.
pub const MAX_ATTEMPTS: u32 = 4;

/// Several full implementations in one reply need real headroom.
const MAX_TOKENS: u32 = 4_000;
const TIMEOUT_MS: u64 = 180_000;

const SYSTEM: &str = "You are an interview-preparation problem author. You output ONLY valid JSON — no prose, no markdown fences.

Every problem you write must satisfy all of these:
- The reference solution passes the tests.
- The starter code FAILS the tests. An empty body that already passes is a broken exercise.
- Tests are deterministic and cover the happy path plus at least two edge cases.
- No external packages beyond the test runner.
- The solution is idiomatic and under 30 lines.";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateOptions {
    /// The interview pattern to drill. `None` with a statement of your own.
    pub pattern: Option<String>,
    pub difficulty: Difficulty,
    pub languages: Vec<Language>,
    pub count: u32,
    /// A statement to implement instead of inventing one.
    #[serde(default)]
    pub from_prompt: Option<String>,
}

/// What the UI is told while a run is in flight. Model work is slow and
/// opaque; a spinner alone could equally mean working or stuck.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateProgress {
    /// 1-based position in the run.
    pub index: u32,
    pub total: u32,
    pub attempt: u32,
    /// asking | repairing | verifying | saved | rejected
    pub stage: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeneratedProblem {
    pub id: String,
    pub title: String,
    pub languages: Vec<Language>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GenerateReport {
    pub saved: Vec<GeneratedProblem>,
    /// Why the ones that did not make it were turned away.
    pub rejected: Vec<String>,
    /// The single most useful sentence to put in front of the user.
    pub cause: String,
}

/// Two-sided verification of one language.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Verification {
    pub language: Language,
    /// The tests pass against the reference solution.
    pub solution_passes: bool,
    /// The tests fail against the starter — otherwise there is nothing to do.
    pub starter_fails: bool,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

/// A previous attempt and why it failed.
#[derive(Debug, Clone)]
struct Repair {
    /// The JSON the model returned last time.
    previous: String,
    /// A validation message, or the failing test output.
    failure: String,
}

fn language_rules(language: Language) -> String {
    match language {
        Language::Python => "- python: the TEST FILE ONLY uses pytest style, plain `def test_*()` with `assert`. Import as: from SLUG import ENTRY_POINT
  Use snake_case for the entry point. \"starter\" and \"solution\" are the module under
  test: no pytest import, no test functions."
            .to_string(),
        Language::Typescript | Language::Javascript => {
            let id = language.id();
            let extra = if language == Language::Typescript {
                " Annotate parameters and the return type."
            } else {
                " Plain JavaScript, no type annotations."
            };
            format!(
                "- {id}: the TEST FILE ONLY uses bun:test style, `import {{ expect, test }} from 'bun:test';`. Import as: import {{ ENTRY_POINT }} from './SLUG';
  Use camelCase for the entry point. \"starter\" and \"solution\" must EXPORT it
  (`export function ENTRY_POINT(...)`) — the tests import it by name — and must NOT
  import from 'bun:test' or contain test() calls.{extra}"
            )
        }
    }
}

fn build_prompt(opts: &GenerateOptions, avoid_titles: &[String]) -> String {
    let patterns = catalog::patterns();
    let info = opts
        .pattern
        .as_deref()
        .and_then(|id| patterns.into_iter().find(|p| p.id == id));

    let brief = match opts.from_prompt.as_deref().map(str::trim) {
        Some(statement) if !statement.is_empty() => format!(
            "Implement THIS problem statement, keeping its meaning exactly:\n\"\"\"\n{}\n\"\"\"",
            clip(statement, 2_000)
        ),
        _ => {
            let label = info
                .as_ref()
                .map(|p| p.label.clone())
                .or_else(|| opts.pattern.clone())
                .unwrap_or_else(|| "classic algorithms".to_string());
            let description = info
                .as_ref()
                .map(|p| format!("\nThe pattern is: {}", p.description))
                .unwrap_or_default();
            format!(
                "Invent one {} problem that drills the \"{label}\" pattern.{description}",
                opts.difficulty.id()
            )
        }
    };

    let avoid = if avoid_titles.is_empty() {
        String::new()
    } else {
        format!(
            "\nDo NOT reuse these problems: {}.",
            avoid_titles
                .iter()
                .take(40)
                .cloned()
                .collect::<Vec<_>>()
                .join(", ")
        )
    };

    let ids: Vec<&str> = opts.languages.iter().map(|l| l.id()).collect();
    let impl_lines = ids
        .iter()
        .map(|l| format!("    \"{l}\": {{ \"starter\": \"...\", \"solution\": \"...\", \"tests\": \"...\" }}"))
        .collect::<Vec<_>>()
        .join(",\n");
    let rules = opts
        .languages
        .iter()
        .map(|l| language_rules(*l))
        .collect::<Vec<_>>()
        .join("\n");

    format!(
        "{brief}{avoid}

Write it for these languages: {langs}.
Every language must implement the SAME problem with the SAME behaviour.

Return JSON with exactly these keys:
{{
  \"title\": \"short problem name\",
  \"prompt\": \"markdown statement, 2-4 sentences, including constraints\",
  \"topics\": [\"kebab-case\", \"tags\"],
  \"hint\": \"one sentence that points at the technique without giving the answer\",
  \"entry_point\": \"the function or class the tests use\",
  \"implementations\": {{
{impl_lines}
  }}
}}

Language rules:
{rules}

In every test file, write the import with the literal string SLUG — the runner
rewrites it to the real filename.",
        langs = ids.join(", ")
    )
}

/// Ask the model to correct its own output against a specific failure.
fn repair_prompt(failure: &str) -> String {
    format!(
        "That output was rejected:

{}

Return the COMPLETE corrected JSON — the same shape as before, with every key
present. Do not apologise or explain; output JSON only.

Common causes, in case one applies:
- \"starter\", \"solution\" or \"tests\" missing, or nested under the wrong key.
- The entry point not exported, so the test cannot import it by name.
- \"starter\" or \"solution\" importing the test runner, or containing tests.
- The test file importing a guessed filename instead of the literal SLUG.
- The reference solution not actually satisfying its own tests.
- The starter already passing, which leaves nothing to solve.",
        clip(failure, 2_000)
    )
}

/// One generation turn. Hands back the model's raw reply as well, so a caller
/// can quote it in a repair turn: parsing and discarding it leaves nothing to
/// correct.
async fn ask(
    cfg: &LlmConfig,
    api_key: Option<&str>,
    opts: &GenerateOptions,
    avoid_titles: &[String],
    repair: Option<&Repair>,
) -> Result<(Value, String)> {
    let mut messages = vec![
        Message::system(SYSTEM),
        Message::user(build_prompt(opts, avoid_titles)),
    ];
    // A repair turn is modelled as a real exchange: the model sees its own
    // reply and the specific complaint, which works far better than re-asking
    // the original question and hoping for a different answer.
    if let Some(r) = repair {
        messages.push(Message::assistant(clip(&r.previous, 12_000)));
        messages.push(Message::user(repair_prompt(&r.failure)));
    }

    let from_prompt = opts
        .from_prompt
        .as_deref()
        .map(|p| !p.trim().is_empty())
        .unwrap_or(false);
    let opts = ChatOptions {
        json: true,
        // Inventing a problem wants variety; implementing a given statement
        // wants obedience.
        temperature: Some(if from_prompt { 0.3 } else { 0.85 }),
        max_tokens: Some(MAX_TOKENS),
        timeout_ms: Some(TIMEOUT_MS),
    };
    llm::chat_json::<Value>(cfg, api_key, &messages, &opts).await
}

/// Turn one model reply into a problem, or say what is wrong with it.
///
/// Only structural checks happen here. Correctness is decided by running the
/// tests: a model that emits a plausible but wrong solution passes every static
/// check there is.
pub fn normalize(raw: &Value, opts: &GenerateOptions, now_ms: i64) -> Result<Problem> {
    let title = text(raw, &["title"]).trim().to_string();
    if title.is_empty() {
        bail!("the model returned no title");
    }
    let entry = text(raw, &["entry_point", "entryPoint"]).trim().to_string();
    if entry.is_empty() {
        bail!("the model returned no entry point");
    }
    let has_implementations = raw
        .get("implementations")
        .map(Value::is_object)
        .unwrap_or(false);
    // A single-language reply may put the code at the top level instead.
    let hoisted = opts.languages.len() == 1 && raw.get("solution").is_some();
    if !(has_implementations || hoisted) {
        bail!("the model returned no implementations");
    }

    let mut implementations: IndexMap<String, Implementation> = IndexMap::new();
    let mut problems: Vec<String> = Vec::new();

    for language in &opts.languages {
        let id = language.id();
        let Some(found) = pick_implementation(raw, *language, opts.languages.len() == 1) else {
            problems.push(format!("{id}: no implementation returned"));
            continue;
        };
        let missing: Vec<&str> = [
            ("starter", &found.starter),
            ("solution", &found.solution),
            ("tests", &found.tests),
        ]
        .iter()
        .filter(|(_, v)| v.trim().is_empty())
        .map(|(k, _)| *k)
        .collect();
        if !missing.is_empty() {
            // Say *which* fields are absent: "has no assertions" is misleading
            // when the field was never there.
            problems.push(format!("{id}: missing {}", missing.join(", ")));
            continue;
        }
        if let Some(bad) = ["starter", "solution"].iter().find(|f| {
            let source = if **f == "starter" {
                &found.starter
            } else {
                &found.solution
            };
            !looks_like_source(source)
        }) {
            problems.push(format!("{id}: \"{bad}\" is not source code"));
            continue;
        }
        if !has_assertions(&found.tests) {
            problems.push(format!("{id}: the test file has no test() or assert calls"));
            continue;
        }

        implementations.insert(
            id.to_string(),
            Implementation {
                // The tests import the entry point by name, so the module has
                // to export it and must not drag the test runner in with it.
                // Both are mechanical repairs, in the same spirit as rewriting
                // the SLUG import: a formatting slip is not a reason to throw
                // away an otherwise correct generation.
                starter: as_importable_module(&found.starter, &entry, *language),
                solution: as_importable_module(&found.solution, &entry, *language),
                tests: ensure_newline(&bind_slug(&found.tests)),
            },
        );
    }

    if implementations.is_empty() {
        bail!(if problems.is_empty() {
            "the model produced no usable implementation".to_string()
        } else {
            problems.join("; ")
        });
    }

    let topics = {
        let list = string_list(raw, "topics");
        if list.is_empty() {
            vec![opts
                .pattern
                .clone()
                .unwrap_or_else(|| opts.difficulty.id().to_string())]
        } else {
            list.iter().map(|t| catalog::slugify(t)).collect()
        }
    };
    let prompt = text(raw, &["prompt"]).trim().to_string();
    let hint = text(raw, &["hint"]).trim().to_string();

    Ok(Problem {
        id: format!(
            "gen-{}-{}",
            catalog::slugify(&title),
            base36(now_ms.max(0) as u64)
        ),
        title: title.clone(),
        prompt: if prompt.is_empty() { title } else { prompt },
        difficulty: opts.difficulty,
        topics,
        implementations,
        order: None,
        pattern: opts.pattern.clone(),
        hint: if hint.is_empty() { None } else { Some(hint) },
        translations: None,
        source: "generated".to_string(),
    })
}

struct Found {
    starter: String,
    solution: String,
    tests: String,
}

/// Pull one language's implementation out of the reply, tolerating the shapes
/// models actually return.
///
/// A frequent one is half-hoisted: `implementations.typescript` holds only
/// `starter`, while `solution` and `tests` sit at the top level beside it.
/// Rejecting that wastes a correct generation over a formatting slip. The
/// top-level fallback applies only to a single-language request: with two
/// languages a hoisted field is ambiguous and would be silently wrong.
fn pick_implementation(raw: &Value, language: Language, allow_top_level: bool) -> Option<Found> {
    let nested = raw
        .get("implementations")
        .and_then(|m| language_entry(m, language));
    let pick = |field: &str| -> String {
        if let Some(from_nested) = nested.and_then(|n| n.get(field)).and_then(Value::as_str) {
            if !from_nested.trim().is_empty() {
                return from_nested.to_string();
            }
        }
        if allow_top_level {
            if let Some(from_top) = raw.get(field).and_then(Value::as_str) {
                if !from_top.trim().is_empty() {
                    return from_top.to_string();
                }
            }
        }
        String::new()
    };

    let found = Found {
        starter: pick("starter"),
        solution: pick("solution"),
        tests: pick("tests"),
    };
    if nested.is_none() && found.starter.is_empty() && found.solution.is_empty() {
        return None;
    }
    Some(found)
}

/// The entry for a language, under its id or one of the names models use for
/// it ("ts", "py", "js").
fn language_entry(map: &Value, language: Language) -> Option<&Value> {
    let aliases: &[&str] = match language {
        Language::Typescript => &["typescript", "ts"],
        Language::Javascript => &["javascript", "js"],
        Language::Python => &["python", "py", "python3"],
    };
    aliases.iter().find_map(|key| map.get(*key))
}

pub(crate) fn text(raw: &Value, keys: &[&str]) -> String {
    keys.iter()
        .find_map(|k| raw.get(*k).and_then(Value::as_str))
        .unwrap_or_default()
        .to_string()
}

/// A list of strings, tolerating the single string a model sometimes sends.
pub(crate) fn string_list(raw: &Value, key: &str) -> Vec<String> {
    match raw.get(key) {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_string)
            .filter(|s| !s.trim().is_empty())
            .collect(),
        Some(Value::String(one)) if !one.trim().is_empty() => {
            one.split(',').map(|s| s.trim().to_string()).collect()
        }
        _ => Vec::new(),
    }
}

fn has_assertions(tests: &str) -> bool {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\b(test|it|assert|expect)\b").unwrap())
        .is_match(tests)
}

/// Reject values that are technically strings but obviously not code — a bare
/// path, a one-liner, a stringified list of test descriptions. Cheap
/// heuristics only; the real check is that the tests run.
pub fn looks_like_source(s: &str) -> bool {
    static PATH: OnceLock<Regex> = OnceLock::new();
    static KEYWORD: OnceLock<Regex> = OnceLock::new();
    let path = PATH.get_or_init(|| Regex::new(r"^\.?/?[\w./-]+\.\w{1,4}$").unwrap());
    let keyword =
        KEYWORD.get_or_init(|| Regex::new(r"\b(function|def|const|let|class|return)\b").unwrap());

    let text = s.trim();
    if text.chars().count() < 20 {
        return false;
    }
    if path.is_match(text) {
        return false;
    }
    if text.starts_with('[') || text.starts_with('{') {
        static IMPORTISH: OnceLock<Regex> = OnceLock::new();
        let importish = IMPORTISH.get_or_init(|| {
            Regex::new(r"\b(function|def|const|let|class|import|return)\b").unwrap()
        });
        if !importish.is_match(text) {
            return false;
        }
    }
    text.contains('\n') || keyword.is_match(text)
}

/// Strip the test runner out of the module under test.
///
/// Models routinely copy `import { expect, test } from 'bun:test';` into the
/// starter and the solution because the prompt mentions bun:test at all. In
/// typing-target mode the solution is transcribed keystroke by keystroke, so a
/// stray import is typed along with everything else.
pub fn strip_test_runner(source: &str, language: Language) -> String {
    static PYTEST: OnceLock<Regex> = OnceLock::new();
    static BUN: OnceLock<Regex> = OnceLock::new();
    let stripped = if language == Language::Python {
        PYTEST
            .get_or_init(|| Regex::new(r"(?m)^[ \t]*import[ \t]+pytest[ \t]*$").unwrap())
            .replace_all(source, "")
    } else {
        BUN.get_or_init(|| {
            Regex::new(
                r#"(?m)^[ \t]*import[ \t]*\{[^}]*\}[ \t]*from[ \t]*['"]bun:test['"];?[ \t]*$"#,
            )
            .unwrap()
        })
        .replace_all(source, "")
    };
    stripped.trim_start_matches('\n').to_string()
}

/// Make sure the entry point is exported, because the generated test imports
/// it by name. A model that writes a bare `function isEven()` produces a test
/// that fails with "isEven is not defined". Python needs nothing: module-level
/// names are already importable.
pub fn export_entry(source: &str, entry: &str, language: Language) -> String {
    if language == Language::Python || entry.trim().is_empty() {
        return source.to_string();
    }
    let escaped = regex::escape(entry);
    // Already exported, in any of the forms a model might emit.
    if Regex::new(&format!(r"\bexport\b[^\n]*\b{escaped}\b"))
        .map(|re| re.is_match(source))
        .unwrap_or(false)
    {
        return source.to_string();
    }
    let declaration = Regex::new(&format!(
        r"(?m)^([ \t]*)((?:async[ \t]+)?(?:function|class|const|let|var)[ \t]+{escaped}\b)"
    ));
    if let Ok(re) = declaration {
        if re.is_match(source) {
            return re.replace(source, "${1}export ${2}").to_string();
        }
    }
    // The declaration is in a shape we do not recognise; append an explicit
    // export rather than leave the test unable to resolve the name.
    format!("{}\nexport {{ {entry} }};\n", ensure_newline(source))
}

/// Both repairs, in the order they have to run.
pub fn as_importable_module(source: &str, entry: &str, language: Language) -> String {
    ensure_newline(&export_entry(
        &strip_test_runner(source, language),
        entry,
        language,
    ))
}

/// Make the test file import through the literal SLUG the runner rewrites. A
/// model that invented a filename produces a dead import, which is a
/// mechanical fix rather than a reason to discard the whole problem.
pub fn bind_slug(tests: &str) -> String {
    if tests.contains("SLUG") {
        return tests.to_string();
    }
    static FROM_PATH: OnceLock<Regex> = OnceLock::new();
    static PY_FROM: OnceLock<Regex> = OnceLock::new();
    let step = FROM_PATH
        .get_or_init(|| Regex::new(r#"(from[ \t]+['"])\./[^'"]+(['"])"#).unwrap())
        .replace_all(tests, "${1}./SLUG${2}");
    PY_FROM
        .get_or_init(|| {
            Regex::new(r"(?m)^([ \t]*from[ \t]+)[A-Za-z_]\w*([ \t]+import[ \t])").unwrap()
        })
        .replace_all(&step, "${1}SLUG${2}")
        .to_string()
}

pub(crate) fn ensure_newline(s: &str) -> String {
    if s.ends_with('\n') {
        s.to_string()
    } else {
        format!("{s}\n")
    }
}

pub(crate) fn clip(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    s.chars().take(max).collect()
}

pub(crate) fn base36(mut n: u64) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".to_string();
    }
    let mut out = Vec::new();
    while n > 0 {
        out.push(DIGITS[(n % 36) as usize]);
        n /= 36;
    }
    out.reverse();
    String::from_utf8(out).unwrap_or_default()
}

/// Run a problem's tests for real, in a scratch directory.
///
/// This is what separates a usable exercise from a plausible-looking one. The
/// only reliable signal is the two-sided one:
///
///   - the tests pass against the reference solution → the solution is correct
///   - the tests fail against the starter            → there is something to do
pub async fn verify(problem: &Problem, languages: &[Language]) -> Vec<Verification> {
    let mut results = Vec::new();
    for language in languages {
        if !problem.supports(*language) {
            continue;
        }
        results.push(verify_one(problem, *language).await);
    }
    results
}

async fn verify_one(problem: &Problem, language: Language) -> Verification {
    let mut result = Verification {
        language,
        solution_passes: false,
        starter_fails: false,
        ok: false,
        detail: None,
    };
    let exercise = match catalog::to_exercise(problem, language, "en") {
        Ok(exercise) => exercise,
        Err(e) => {
            result.detail = Some(e.to_string());
            return result;
        }
    };
    let dir = scratch_dir();

    // The solution must satisfy the tests.
    let with_solution = runner::run_tests_in(&exercise, &exercise.solution, &dir).await;
    // The starter must not — otherwise there is nothing to practise.
    let with_starter = runner::run_tests_in(&exercise, &exercise.starter, &dir).await;
    let _ = std::fs::remove_dir_all(&dir);

    match (with_solution, with_starter) {
        (Ok(solution), Ok(starter)) => {
            result.solution_passes = solution.passed;
            result.starter_fails = !starter.passed;
            result.ok = result.solution_passes && result.starter_fails;
            result.detail = if !result.solution_passes {
                Some(format!(
                    "The reference solution fails its own tests:\n{}",
                    clip(&solution.output, 1_500)
                ))
            } else if !result.starter_fails {
                Some("The starter already passes — the exercise asks for nothing.".to_string())
            } else {
                None
            };
        }
        (Err(e), _) | (_, Err(e)) => result.detail = Some(e.to_string()),
    }
    result
}

/// A directory of its own per verification: two languages of the same problem
/// must not meet in pytest's module namespace, and the practice directory
/// belongs to the user's own session.
fn scratch_dir() -> PathBuf {
    use std::sync::atomic::{AtomicU64, Ordering};
    static SEQ: AtomicU64 = AtomicU64::new(0);
    store::store_dir().join("verify").join(format!(
        "{}-{}",
        std::process::id(),
        SEQ.fetch_add(1, Ordering::Relaxed)
    ))
}

/// Languages that verified end to end.
pub fn verified_languages(results: &[Verification]) -> Vec<Language> {
    results
        .iter()
        .filter(|r| r.ok)
        .map(|r| r.language)
        .collect()
}

/// Turn verification results into something the model can act on.
fn describe_failure(results: &[Verification]) -> String {
    let failed: Vec<&Verification> = results.iter().filter(|r| !r.ok).collect();
    if failed.is_empty() {
        return "the tests did not behave as required".to_string();
    }
    failed
        .iter()
        .map(|r| {
            format!(
                "{}: {}",
                r.language.id(),
                r.detail
                    .as_deref()
                    .unwrap_or("tests did not behave as required")
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// The most useful sentence to put in front of the user.
///
/// Several failures are things they can fix immediately — a stopped Ollama, a
/// missing test runner — and those deserve naming rather than being flattened
/// into "generation failed".
pub fn first_cause(rejected: &[String]) -> String {
    let text = rejected.join(" ").to_lowercase();
    let has = |needles: &[&str]| needles.iter().any(|n| text.contains(n));

    if has(&[
        "connection refused",
        "econnrefused",
        "error sending request",
        "tcp connect",
    ]) {
        return "The LLM endpoint is unreachable — is Ollama running?".to_string();
    }
    if has(&["no models installed", "no model configured"]) {
        return "No model is available at that endpoint. Pull one, or pick another in Settings."
            .to_string();
    }
    // Checked before the model branch below: "command not found" also
    // contains "not found", and the runner is the more specific match.
    if has(&["command not found", "could not run the tests", "enoent"]) {
        return "The test runner could not be started — check that bun (or python3) is on your PATH."
            .to_string();
    }
    if has(&["not found", "404"]) {
        return "The configured model is not installed. Pick another in Settings.".to_string();
    }
    if has(&["timed out", "timeout"]) {
        return "The model timed out. A smaller model, or fewer languages at once, usually helps."
            .to_string();
    }
    if has(&[
        "missing starter",
        "missing solution",
        "missing tests",
        "returned no",
    ]) {
        return "The model kept omitting required fields — it is likely too small for this task."
            .to_string();
    }
    if has(&["fails its own tests"]) {
        return "The model wrote a solution that fails its own tests.".to_string();
    }
    if has(&["starter already passes"]) {
        return "The model wrote a starter that already passes, leaving nothing to solve."
            .to_string();
    }
    rejected
        .first()
        .map(|r| format!("Last error — {r}"))
        .unwrap_or_default()
}

/// Grow the catalogue with the model, saving only what verifies.
pub async fn generate_problems<F>(
    opts: &GenerateOptions,
    now_ms: i64,
    mut progress: F,
) -> Result<GenerateReport>
where
    F: FnMut(GenerateProgress),
{
    if opts.languages.is_empty() {
        bail!("pick at least one language");
    }
    let settings = store::read_settings();
    let api_key = store::read_api_key();
    let cfg = &settings.llm;

    let total = opts.count.max(1);
    let mut saved: Vec<GeneratedProblem> = Vec::new();
    let mut rejected: Vec<String> = Vec::new();
    // Avoid what already exists *and* what this run has just produced.
    let mut avoid: Vec<String> = catalog::all_problems()
        .into_iter()
        .map(|p| p.title)
        .collect();

    for index in 1..=total {
        let mut repair: Option<Repair> = None;
        let mut last_error = "unknown".to_string();

        for attempt in 1..=MAX_ATTEMPTS {
            progress(GenerateProgress {
                index,
                total,
                attempt,
                stage: if attempt == 1 { "asking" } else { "repairing" }.to_string(),
                detail: if attempt == 1 {
                    "asking the model".to_string()
                } else {
                    clip(&last_error, 240)
                },
            });

            let (raw, reply) =
                match ask(cfg, api_key.as_deref(), opts, &avoid, repair.as_ref()).await {
                    Ok(pair) => pair,
                    Err(e) => {
                        // A transport or endpoint failure is not something the
                        // model can repair; stop asking it to.
                        last_error = root(&e);
                        break;
                    }
                };

            let problem = match normalize(&raw, opts, now_ms) {
                Ok(problem) => problem,
                Err(e) => {
                    last_error = e.to_string();
                    repair = Some(Repair {
                        previous: reply,
                        failure: last_error.clone(),
                    });
                    continue;
                }
            };

            progress(GenerateProgress {
                index,
                total,
                attempt,
                stage: "verifying".to_string(),
                detail: format!("running \"{}\" tests", problem.title),
            });
            let results = verify(&problem, &opts.languages).await;
            let ok = verified_languages(&results);
            if ok.is_empty() {
                last_error = describe_failure(&results);
                repair = Some(Repair {
                    previous: reply,
                    failure: last_error.clone(),
                });
                continue;
            }

            // Keep only the languages that verified, rather than shipping a
            // broken implementation beside working ones.
            let mut keep = problem.clone();
            keep.implementations
                .retain(|id, _| ok.iter().any(|l| l.id() == id));
            store::save_problem(&keep)?;
            progress(GenerateProgress {
                index,
                total,
                attempt,
                stage: "saved".to_string(),
                detail: keep.title.clone(),
            });
            avoid.push(keep.title.clone());
            saved.push(GeneratedProblem {
                id: keep.id,
                title: keep.title,
                languages: ok,
            });
            repair = None;
            break;
        }

        if repair.is_some() || saved.len() < index as usize {
            progress(GenerateProgress {
                index,
                total,
                attempt: MAX_ATTEMPTS,
                stage: "rejected".to_string(),
                detail: clip(&last_error, 240),
            });
            rejected.push(last_error);
        }
    }

    Ok(GenerateReport {
        cause: if saved.is_empty() {
            first_cause(&rejected)
        } else {
            String::new()
        },
        saved,
        rejected,
    })
}

/// How many times a rejected lesson is handed back to the model.
pub const MAX_LESSON_ATTEMPTS: u32 = 3;

const LESSON_SYSTEM: &str = "You write computer-science lessons as JSON. You output ONLY valid JSON, no prose around it. You explain why an algorithm works, not what its code says line by line.";

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonRequest {
    /// What the lesson should explain.
    pub topic: String,
    /// Which part of the syllabus it belongs to.
    pub category: String,
    #[serde(default)]
    pub pattern: Option<String>,
}

fn lesson_prompt(req: &LessonRequest, previous_error: Option<&str>) -> String {
    let rejected = previous_error
        .map(|e| {
            format!(
                "Your previous attempt was REJECTED:\n{}\n\nFix exactly that and return the whole lesson again.\n\n",
                clip(e, 1_500)
            )
        })
        .unwrap_or_default();
    format!(
        "{rejected}Write a lesson explaining: {topic}

Category: {category}

Return JSON:
{{
  \"title\": \"…\",
  \"summary\": \"one line — what it does and why it works\",
  \"category\": \"{category}\",
  \"pattern\": \"…\",          // optional interview pattern, omit if unsure
  \"sections\": [{{ \"id\": \"idea\", \"heading\": \"…\", \"body\": \"markdown\" }}],
  \"complexity\": {{ \"time\": {{ \"best\": \"…\", \"average\": \"…\", \"worst\": \"…\" }}, \"space\": \"…\", \"note\": \"…\" }},
  \"code\": {{ \"typescript\": \"…\", \"python\": \"…\" }}
}}

The rules that are checked — a lesson failing any of these is rejected whole:

1. At least three sections, each with a heading and a body of real prose.
2. \"code\" holds complete, runnable reference implementations under the keys
   \"typescript\" and \"python\". No pseudocode.
3. No markdown fences inside the code fields: the value is the source itself.

On the prose: write 3-5 sections that explain WHY the algorithm works — the
invariant it maintains, why the bound is what it is, the mistake people make
implementing it. A reader can already see the code; what they cannot see is
the reasoning. Do not restate the code in words.",
        topic = clip(req.topic.trim(), 400),
        category = req.category
    )
}

/// Validate one lesson reply, or say what is wrong with it.
pub fn normalize_lesson(
    raw: &Value,
    req: &LessonRequest,
    now_ms: i64,
) -> Result<super::types::Lesson> {
    use super::types::{Lesson, LessonSection};

    let title = text(raw, &["title"]).trim().to_string();
    if title.is_empty() {
        bail!("the model returned no title");
    }
    let summary = text(raw, &["summary"]).trim().to_string();
    if summary.is_empty() {
        bail!("the model returned no summary");
    }

    let sections: Vec<LessonSection> = raw
        .get("sections")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|s| {
                    let heading = text(s, &["heading", "title"]).trim().to_string();
                    let body = text(s, &["body", "content"]).trim().to_string();
                    if heading.is_empty() || body.is_empty() {
                        return None;
                    }
                    let id = text(s, &["id"]).trim().to_string();
                    Some(LessonSection {
                        id: if id.is_empty() {
                            catalog::slugify(&heading)
                        } else {
                            catalog::slugify(&id)
                        },
                        heading,
                        body,
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    if sections.len() < 3 {
        bail!(
            "the lesson needs at least three sections with a heading and a body; it had {}",
            sections.len()
        );
    }

    let mut code: IndexMap<String, String> = IndexMap::new();
    if let Some(map) = raw.get("code").filter(|c| c.is_object()) {
        for language in Language::ALL {
            // Models key the code by the language's name or its short alias.
            if let Some(source) = language_entry(map, language).and_then(Value::as_str) {
                let cleaned = strip_fences(source);
                if looks_like_source(&cleaned) {
                    code.insert(language.id().to_string(), ensure_newline(&cleaned));
                }
            }
        }
    }
    if code.is_empty() {
        bail!("the lesson carries no reference code — \"code\" needs runnable source per language");
    }

    // A category the model invented would hide the lesson from every list, so
    // the requested one wins unless the reply names a real one.
    let known: Vec<String> = catalog::lesson_categories()
        .into_iter()
        .map(|c| c.id)
        .collect();
    let replied = text(raw, &["category"]).trim().to_string();
    let category = if known.contains(&replied) {
        replied
    } else if known.contains(&req.category) {
        req.category.clone()
    } else {
        known
            .first()
            .cloned()
            .unwrap_or_else(|| "foundations".into())
    };

    let pattern = {
        let replied = text(raw, &["pattern"]).trim().to_string();
        let patterns: Vec<String> = catalog::patterns().into_iter().map(|p| p.id).collect();
        req.pattern
            .clone()
            .filter(|p| patterns.contains(p))
            .or_else(|| {
                let slug = catalog::slugify(&replied);
                patterns.into_iter().find(|p| *p == slug)
            })
    };

    Ok(Lesson {
        id: format!(
            "gen-{}-{}",
            catalog::slugify(&title),
            base36(now_ms.max(0) as u64)
        ),
        category,
        title,
        summary,
        pattern,
        order: None,
        sections,
        complexity: raw.get("complexity").cloned().filter(|c| c.is_object()),
        code,
        view: None,
        practice: Vec::new(),
    })
}

/// Strip the markdown fences a model adds around a code field even when told
/// the value is the source itself.
pub(crate) fn strip_fences(source: &str) -> String {
    let text = source.trim();
    let Some(rest) = text.strip_prefix("```") else {
        return text.to_string();
    };
    // The opening fence may carry a language tag.
    let body = rest.split_once('\n').map(|(_, b)| b).unwrap_or("");
    body.trim_end()
        .strip_suffix("```")
        .unwrap_or(body)
        .trim_end()
        .to_string()
}

/// Write a lesson with the model, retrying against the exact complaint, and
/// save it only once it passes.
pub async fn generate_lesson<F>(
    req: &LessonRequest,
    now_ms: i64,
    mut progress: F,
) -> Result<super::types::Lesson>
where
    F: FnMut(GenerateProgress),
{
    if req.topic.trim().is_empty() {
        bail!("name an algorithm or technique for the lesson to explain");
    }
    let settings = store::read_settings();
    let api_key = store::read_api_key();
    let mut last_error: Option<String> = None;

    for attempt in 1..=MAX_LESSON_ATTEMPTS {
        progress(GenerateProgress {
            index: 1,
            total: 1,
            attempt,
            stage: if attempt == 1 { "asking" } else { "repairing" }.to_string(),
            detail: last_error
                .clone()
                .unwrap_or_else(|| "asking the model".to_string()),
        });

        let messages = [
            Message::system(LESSON_SYSTEM),
            Message::user(lesson_prompt(req, last_error.as_deref())),
        ];
        let reply = llm::chat_json::<Value>(
            &settings.llm,
            api_key.as_deref(),
            &messages,
            &ChatOptions {
                json: true,
                temperature: Some(0.3),
                // Several sections plus two implementations is a lot of JSON.
                max_tokens: Some(8_000),
                timeout_ms: Some(300_000),
            },
        )
        .await;

        let raw = match reply {
            Ok((raw, _)) => raw,
            // A transport failure is not something the model can repair.
            Err(e) => bail!(root(&e)),
        };
        match normalize_lesson(&raw, req, now_ms) {
            Ok(lesson) => {
                store::save_lesson(&lesson)?;
                progress(GenerateProgress {
                    index: 1,
                    total: 1,
                    attempt,
                    stage: "saved".to_string(),
                    detail: lesson.title.clone(),
                });
                return Ok(lesson);
            }
            Err(e) => last_error = Some(e.to_string()),
        }
    }

    let detail = last_error.unwrap_or_else(|| "unknown".to_string());
    progress(GenerateProgress {
        index: 1,
        total: 1,
        attempt: MAX_LESSON_ATTEMPTS,
        stage: "rejected".to_string(),
        detail: clip(&detail, 240),
    });
    bail!("no usable lesson in {MAX_LESSON_ATTEMPTS} attempts — {detail}")
}

pub(crate) fn root(e: &anyhow::Error) -> String {
    let mut parts: Vec<String> = e.chain().map(|c| c.to_string()).collect();
    parts.dedup();
    parts.join(": ")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opts(languages: &[Language]) -> GenerateOptions {
        GenerateOptions {
            pattern: Some("arrays-hashing".into()),
            difficulty: Difficulty::Easy,
            languages: languages.to_vec(),
            count: 1,
            from_prompt: None,
        }
    }

    fn reply(ts: Value) -> Value {
        serde_json::json!({
            "title": "Count Evens",
            "prompt": "Count the even numbers.",
            "topics": ["array", "Counting"],
            "hint": "one pass is enough",
            "entry_point": "countEvens",
            "implementations": { "typescript": ts },
        })
    }

    fn good_ts() -> Value {
        serde_json::json!({
            "starter": "export function countEvens(xs: number[]): number {\n  return 0;\n}\n",
            "solution": "export function countEvens(xs: number[]): number {\n  return xs.filter((x) => x % 2 === 0).length;\n}\n",
            "tests": "import { expect, test } from 'bun:test';\nimport { countEvens } from './SLUG';\ntest('counts', () => { expect(countEvens([1,2])).toBe(1); });\n",
        })
    }

    #[test]
    fn a_complete_reply_becomes_a_problem() {
        let problem = normalize(&reply(good_ts()), &opts(&[Language::Typescript]), 1).unwrap();
        assert_eq!(problem.title, "Count Evens");
        assert_eq!(problem.source, "generated");
        assert_eq!(
            problem.topics,
            ["array", "counting"],
            "topics are slugified"
        );
        assert_eq!(problem.hint.as_deref(), Some("one pass is enough"));
        assert!(problem.id.starts_with("gen-count-evens-"));
        assert!(problem.supports(Language::Typescript));
    }

    #[test]
    fn a_missing_title_or_entry_point_is_named_as_such() {
        let mut raw = reply(good_ts());
        raw["title"] = Value::String("  ".into());
        let err = normalize(&raw, &opts(&[Language::Typescript]), 1).unwrap_err();
        assert!(err.to_string().contains("no title"), "{err}");

        let mut raw = reply(good_ts());
        raw.as_object_mut().unwrap().remove("entry_point");
        let err = normalize(&raw, &opts(&[Language::Typescript]), 1).unwrap_err();
        assert!(err.to_string().contains("no entry point"), "{err}");
    }

    #[test]
    fn the_rejection_says_which_field_was_missing() {
        let mut ts = good_ts();
        ts.as_object_mut().unwrap().remove("tests");
        let err = normalize(&reply(ts), &opts(&[Language::Typescript]), 1).unwrap_err();
        assert!(err.to_string().contains("missing tests"), "{err}");
    }

    #[test]
    fn a_field_that_is_not_code_is_turned_away() {
        let mut ts = good_ts();
        ts["solution"] = Value::String("./solutions/count-evens.ts".into());
        let err = normalize(&reply(ts), &opts(&[Language::Typescript]), 1).unwrap_err();
        assert!(err.to_string().contains("not source code"), "{err}");

        let mut ts = good_ts();
        ts["tests"] = Value::String("counts the evens, handles an empty list, ignores odds".into());
        let err = normalize(&reply(ts), &opts(&[Language::Typescript]), 1).unwrap_err();
        assert!(err.to_string().contains("no test()"), "{err}");
    }

    #[test]
    fn a_half_hoisted_reply_is_repaired_for_one_language() {
        // The shape models actually return: the nested object holds only the
        // starter, the rest sit beside it at the top level.
        let mut raw = reply(serde_json::json!({ "starter": good_ts()["starter"] }));
        raw["solution"] = good_ts()["solution"].clone();
        raw["tests"] = good_ts()["tests"].clone();
        let problem = normalize(&raw, &opts(&[Language::Typescript]), 1).unwrap();
        assert!(problem.implementations["typescript"]
            .solution
            .contains("filter"));
    }

    #[test]
    fn hoisted_fields_are_ambiguous_with_two_languages_so_they_are_not_used() {
        let mut raw = reply(serde_json::json!({ "starter": good_ts()["starter"] }));
        raw["solution"] = good_ts()["solution"].clone();
        raw["tests"] = good_ts()["tests"].clone();
        let err = normalize(&raw, &opts(&[Language::Typescript, Language::Python]), 1).unwrap_err();
        assert!(err.to_string().contains("missing solution"), "{err}");
    }

    #[test]
    fn one_broken_language_does_not_sink_a_working_one() {
        let mut raw = reply(good_ts());
        raw["implementations"]["python"] = serde_json::json!({ "starter": "pass" });
        let problem = normalize(&raw, &opts(&[Language::Typescript, Language::Python]), 1).unwrap();
        assert!(problem.supports(Language::Typescript));
        assert!(!problem.supports(Language::Python));
    }

    #[test]
    fn a_language_under_an_alias_is_still_found() {
        let mut raw = reply(Value::Null);
        raw["implementations"] = serde_json::json!({ "ts": good_ts() });
        let problem = normalize(&raw, &opts(&[Language::Typescript]), 1).unwrap();
        assert!(problem.supports(Language::Typescript));
    }

    #[test]
    fn the_test_runner_is_stripped_out_of_the_module_under_test() {
        let source = "import { expect, test } from 'bun:test';\nexport function f() {}\n";
        let got = strip_test_runner(source, Language::Typescript);
        assert_eq!(got, "export function f() {}\n");

        let py = "import pytest\n\ndef f():\n    pass\n";
        assert_eq!(
            strip_test_runner(py, Language::Python),
            "def f():\n    pass\n"
        );
    }

    #[test]
    fn the_entry_point_ends_up_exported() {
        let bare = "function isEven(n) {\n  return n % 2 === 0;\n}\n";
        let got = export_entry(bare, "isEven", Language::Javascript);
        assert!(got.starts_with("export function isEven"), "{got}");

        // Already exported, in any form: left alone.
        let exported = "export const isEven = (n) => n % 2 === 0;\n";
        assert_eq!(
            export_entry(exported, "isEven", Language::Javascript),
            exported
        );

        // A declaration in another shape gets the keyword in front of it.
        let declared = "const isEven = function (n) { return !(n % 2); };\n";
        let got = export_entry(declared, "isEven", Language::Javascript);
        assert!(got.starts_with("export const isEven"), "{got}");

        // A shape we do not recognise still becomes importable.
        let odd = "module.exports.isEven = (n) => !(n % 2);\n";
        let got = export_entry(odd, "isEven", Language::Javascript);
        assert!(got.contains("export { isEven };"), "{got}");

        // Python needs nothing.
        let py = "def is_even(n):\n    return n % 2 == 0\n";
        assert_eq!(export_entry(py, "is_even", Language::Python), py);
    }

    #[test]
    fn a_guessed_filename_is_rebound_to_the_literal_slug() {
        let ts = "import { f } from './count-evens';\n";
        assert_eq!(bind_slug(ts), "import { f } from './SLUG';\n");

        let py = "from count_evens import f\n";
        assert_eq!(bind_slug(py), "from SLUG import f\n");

        // Already bound: untouched, including other imports.
        let ok = "import { expect } from 'bun:test';\nimport { f } from './SLUG';\n";
        assert_eq!(bind_slug(ok), ok);
    }

    #[test]
    fn source_heuristics_keep_code_and_drop_prose() {
        assert!(looks_like_source(
            "export function f(a: number): number {\n  return a;\n}"
        ));
        assert!(looks_like_source("def solve(xs):\n    return sorted(xs)"));
        assert!(!looks_like_source("./src/solution.ts"));
        assert!(!looks_like_source("short"));
        assert!(!looks_like_source(
            "[\"counts evens\", \"handles empty\", \"ignores odds\"]"
        ));
    }

    #[test]
    fn the_prompt_carries_the_rules_the_runner_actually_enforces() {
        let text = build_prompt(
            &opts(&[Language::Typescript, Language::Python]),
            &["Two Sum".into()],
        );
        assert!(text.contains("Do NOT reuse these problems: Two Sum."));
        assert!(text.contains("literal string SLUG"));
        assert!(text.contains("bun:test"), "typescript rules are present");
        assert!(text.contains("pytest"), "python rules are present");
        assert!(text.contains("arrays-hashing") || text.contains("Arrays"));
    }

    #[test]
    fn a_statement_of_your_own_replaces_the_invented_one() {
        let mut o = opts(&[Language::Python]);
        o.from_prompt = Some("Reverse the words of a sentence.".into());
        let text = build_prompt(&o, &[]);
        assert!(text.contains("Reverse the words of a sentence."));
        assert!(!text.contains("Invent one"));
    }

    #[test]
    fn the_cause_names_what_the_user_can_fix() {
        assert!(first_cause(&["error sending request for url".into()]).contains("Ollama"));
        assert!(first_cause(&["python: command not found".into()]).contains("PATH"));
        assert!(first_cause(
            &["typescript: The reference solution fails its own tests:\n…".into()]
        )
        .contains("fails its own tests"));
        assert!(first_cause(&[]).is_empty());
        // Nothing recognised: the raw reason beats an invented summary.
        assert_eq!(
            first_cause(&["something odd".into()]),
            "Last error — something odd"
        );
    }

    #[test]
    fn ids_are_short_and_unique_enough_to_be_a_file_name() {
        let a = normalize(
            &reply(good_ts()),
            &opts(&[Language::Typescript]),
            1_700_000_000_000,
        )
        .unwrap();
        let b = normalize(
            &reply(good_ts()),
            &opts(&[Language::Typescript]),
            1_700_000_000_001,
        )
        .unwrap();
        assert_ne!(a.id, b.id);
        assert_eq!(catalog::slugify(&a.id), a.id, "the id survives slugifying");
    }
}
