//! The trainer's domain types.
//!
//! Field names cross three boundaries unchanged: the JSON bundled in
//! `assets/training/`, the Tauri commands the UI calls, and the MCP tools an
//! agent calls. They are `camelCase` because the bundled content was authored
//! in TypeScript and renaming it on the way in would make the asset files
//! disagree with every consumer of them.

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Difficulty {
    Easy,
    Medium,
    Hard,
}

impl Difficulty {
    /// Tier order, easiest first.
    pub fn order(self) -> u8 {
        match self {
            Difficulty::Easy => 0,
            Difficulty::Medium => 1,
            Difficulty::Hard => 2,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Difficulty::Easy => "easy",
            Difficulty::Medium => "medium",
            Difficulty::Hard => "hard",
        }
    }

    /// The one-letter badge the catalogue shows.
    pub fn badge(self) -> &'static str {
        match self {
            Difficulty::Easy => "E",
            Difficulty::Medium => "M",
            Difficulty::Hard => "H",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    Typescript,
    Javascript,
    Python,
}

impl Language {
    pub fn id(self) -> &'static str {
        match self {
            Language::Typescript => "typescript",
            Language::Javascript => "javascript",
            Language::Python => "python",
        }
    }

    /// Suffix an exercise id carries, so one problem yields one record per
    /// language without the two colliding in the history.
    pub fn suffix(self) -> &'static str {
        match self {
            Language::Typescript => "ts",
            Language::Javascript => "js",
            Language::Python => "py",
        }
    }

    pub fn extension(self) -> &'static str {
        match self {
            Language::Typescript => "ts",
            Language::Javascript => "js",
            Language::Python => "py",
        }
    }

    pub fn from_id(id: &str) -> Option<Self> {
        match id {
            "typescript" => Some(Language::Typescript),
            "javascript" => Some(Language::Javascript),
            "python" => Some(Language::Python),
            _ => None,
        }
    }

    pub const ALL: [Language; 3] = [Language::Typescript, Language::Javascript, Language::Python];
}

/// How much help the trainer gives while you type.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Mode {
    /// Ghost text shows the exact solution; only the correct character advances.
    TypingTarget,
    /// Free typing with the statement in view; nothing is checked as you go.
    Assisted,
    /// Test-first: the failing tests are shown, you write the implementation.
    Tdd,
    /// No statement, no ghost text, no tests in view. Pure recall.
    Blind,
}

impl Mode {
    pub fn from_id(id: &str) -> Option<Self> {
        match id {
            "typing-target" => Some(Mode::TypingTarget),
            "assisted" => Some(Mode::Assisted),
            "tdd" => Some(Mode::Tdd),
            "blind" => Some(Mode::Blind),
            _ => None,
        }
    }
}

/// One language's implementation of a problem.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Implementation {
    /// Starting file content the user edits.
    pub starter: String,
    /// The reference implementation. Drives the ghost text in typing-target.
    pub solution: String,
    /// Test file content, authored against the literal `SLUG`.
    pub tests: String,
}

/// The statement of a problem in one human language. Only prose travels:
/// identifiers, tests and the solution stay in English or the runner breaks.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Translation {
    pub title: String,
    pub prompt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Problem {
    pub id: String,
    pub title: String,
    /// Markdown statement, language-independent.
    pub prompt: String,
    pub difficulty: Difficulty,
    #[serde(default)]
    pub topics: Vec<String>,
    /// Implementations by language id. A missing `javascript` is derived from
    /// `typescript` when the exercise is built.
    #[serde(default)]
    pub implementations: IndexMap<String, Implementation>,
    /// Ordering within the difficulty tier, low first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<i64>,
    /// The interview pattern this drills. Problems without one group as `other`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    /// Prose in other locales, overlaying the fields above.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub translations: Option<IndexMap<String, Translation>>,
    /// Where it came from. Bundled unless it was written into the store.
    #[serde(default = "builtin_source")]
    pub source: String,
}

fn builtin_source() -> String {
    "builtin".to_string()
}

impl Problem {
    /// Languages this problem can be practised in.
    ///
    /// Only languages with a hand-written implementation. code-trainer also
    /// derived JavaScript by stripping TypeScript annotations with a stack of
    /// lookahead regexes; the `regex` crate has no lookahead, and a
    /// half-working transpiler would hand the user a solution that does not
    /// run. A problem gets JavaScript when someone writes it.
    pub fn languages(&self) -> Vec<Language> {
        Language::ALL
            .into_iter()
            .filter(|l| self.supports(*l))
            .collect()
    }

    pub fn supports(&self, language: Language) -> bool {
        self.implementations.contains_key(language.id())
    }

    /// Title, prompt and hint in `locale`, falling back to the original.
    pub fn localised(&self, locale: &str) -> (String, String, Option<String>) {
        let overlay = self
            .translations
            .as_ref()
            .and_then(|t| t.get(locale))
            .filter(|t| !t.title.trim().is_empty() && !t.prompt.trim().is_empty());
        match overlay {
            Some(t) => (
                t.title.clone(),
                t.prompt.clone(),
                t.hint.clone().or_else(|| self.hint.clone()),
            ),
            None => (self.title.clone(), self.prompt.clone(), self.hint.clone()),
        }
    }
}

/// A problem flattened for one language: what a session actually works on.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Exercise {
    /// `<problem id>-<language suffix>`.
    pub id: String,
    pub problem_id: String,
    pub title: String,
    pub prompt: String,
    pub language: Language,
    pub difficulty: Difficulty,
    pub topics: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hint: Option<String>,
    pub starter: String,
    pub solution: String,
    pub tests: String,
    /// File name the tests import, with `SLUG` already bound to it.
    pub slug: String,
    pub source: String,
    /// The locale the text above was resolved in, and whether that locale
    /// really had text. Carried together so a caller reading Spanish prose can
    /// never also be told there is none.
    pub locale: String,
    pub translated: bool,
}

/// Counters for one session. Mirrors what the practice editor measures.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Metrics {
    /// Characters accepted into the buffer. Excludes blocked keystrokes.
    pub typed_chars: u64,
    /// Keystrokes that did not match the target.
    pub errors: u64,
    /// Keystrokes the guard refused, errors and pastes alike.
    pub blocked: u64,
    /// Ghost-text or hint reveals the user asked for.
    #[serde(default)]
    pub hints_used: u64,
    /// Milliseconds of actual typing: gaps longer than the idle cutoff do not
    /// count, so stopping to think does not deflate WPM.
    pub active_ms: u64,
    /// Words per minute over `active_ms`, five characters to a word.
    pub wpm: u64,
    /// Correct keystrokes over total keystrokes, 0–1.
    pub accuracy: f64,
    #[serde(default)]
    pub test_runs: u64,
    /// True once the exercise was transcribed, or the tests exited 0.
    pub passed: bool,
}

/// A finished session, as it is persisted.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub id: String,
    pub exercise_id: String,
    pub exercise_title: String,
    pub problem_id: String,
    pub language: Language,
    pub difficulty: Difficulty,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    pub mode: Mode,
    /// Unix milliseconds.
    pub started_at: i64,
    pub duration_ms: i64,
    pub metrics: Metrics,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatternInfo {
    pub id: String,
    pub label: String,
    pub description: String,
    /// Codicon name from the extension this content came from. Kept so the
    /// mapping to knock's own icons lives in one place in the UI.
    pub icon: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryInfo {
    pub id: String,
    pub label: String,
    pub description: String,
    pub icon: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LessonSection {
    pub id: String,
    pub heading: String,
    /// Markdown.
    pub body: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Lesson {
    pub id: String,
    pub category: String,
    pub title: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pattern: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<i64>,
    pub sections: Vec<LessonSection>,
    /// Cost table, passed through to the UI as authored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub complexity: Option<serde_json::Value>,
    /// Reference code per language.
    #[serde(default)]
    pub code: IndexMap<String, String>,
    /// Which renderer the step-through visualiser would use.
    #[serde(default)]
    pub view: Option<String>,
    /// Catalogue problem ids that drill this lesson.
    #[serde(default)]
    pub practice: Vec<String>,
}

/// One point a design answer has to address.
///
/// The rubric is what the grader judges against, so it is also what the brief
/// promises to be about: a brief whose rubric asks for something its scenario
/// never mentions is a broken brief, not a hard one.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RubricItem {
    pub id: String,
    pub title: String,
    /// What a complete answer says about this point.
    pub detail: String,
}

/// A system-design or architecture exercise: prose in, prose out, judged
/// against a rubric because there is no test runner for a trade-off.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignBrief {
    pub id: String,
    pub title: String,
    /// `system-design` or `architecture`.
    pub category: String,
    pub difficulty: Difficulty,
    /// Markdown: the situation, in the words a colleague would use.
    pub scenario: String,
    /// What the thing must do.
    pub requirements: Vec<String>,
    /// The numbers and limits that make the design choices real.
    pub constraints: Vec<String>,
    pub rubric: Vec<RubricItem>,
    /// Markdown notes on what a strong answer covers. Held back until the user
    /// asks for it, the way a problem's solution is.
    pub reference: String,
    #[serde(default)]
    pub topics: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<i64>,
    #[serde(default = "builtin_source")]
    pub source: String,
}

/// How well one rubric point was answered.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Coverage {
    Covered,
    Partial,
    Missing,
}

impl Coverage {
    pub fn from_id(id: &str) -> Option<Self> {
        match id.trim().to_ascii_lowercase().as_str() {
            "covered" | "yes" | "full" | "complete" => Some(Coverage::Covered),
            "partial" | "partially" | "some" => Some(Coverage::Partial),
            "missing" | "no" | "none" | "absent" => Some(Coverage::Missing),
            _ => None,
        }
    }

    /// What the point is worth towards the score, in halves.
    fn halves(self) -> u32 {
        match self {
            Coverage::Covered => 2,
            Coverage::Partial => 1,
            Coverage::Missing => 0,
        }
    }
}

/// The grader's verdict on one rubric point.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ItemVerdict {
    pub id: String,
    pub title: String,
    pub verdict: Coverage,
    /// One or two sentences: what the answer said, and what it left out.
    pub comment: String,
}

/// A graded design answer.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Grade {
    /// 0–100, derived here from the verdicts. The model is asked to judge the
    /// points, never to put a number on the whole answer: a score it invents
    /// drifts between runs and cannot be compared with the last attempt.
    pub score: u8,
    pub items: Vec<ItemVerdict>,
    pub strengths: Vec<String>,
    pub gaps: Vec<String>,
    /// What an interviewer would ask next.
    pub questions: Vec<String>,
    pub summary: String,
}

impl Grade {
    /// Score the verdicts: a covered point counts whole, a partial one half.
    pub fn score_of(items: &[ItemVerdict]) -> u8 {
        if items.is_empty() {
            return 0;
        }
        let got: u32 = items.iter().map(|i| i.verdict.halves()).sum();
        let max = items.len() as u32 * 2;
        ((got * 100 + max / 2) / max).min(100) as u8
    }

    pub fn count(&self, verdict: Coverage) -> usize {
        self.items.iter().filter(|i| i.verdict == verdict).count()
    }
}

/// A finished design session, as it is persisted. Kept apart from
/// `SessionRecord`: there is no language here, and no keystroke to measure, so
/// folding these into the typing history would deflate every number in it.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignRecord {
    pub id: String,
    pub brief_id: String,
    pub brief_title: String,
    pub category: String,
    pub difficulty: Difficulty,
    /// Unix milliseconds.
    pub started_at: i64,
    pub duration_ms: i64,
    pub score: u8,
    pub covered: usize,
    pub partial: usize,
    pub missing: usize,
    /// How many times the answer was graded before it was filed.
    pub revisions: u32,
    /// Whether the reference notes were read before filing.
    pub revealed: bool,
    /// Length of the answer, in words.
    pub words: usize,
}
