//! The trainer: practise the code you already understand by typing it out.
//!
//! The split is deliberate. This crate owns the content, the store and every
//! number derived from it, so the app, the CLI and an agent over MCP agree
//! without a daemon in between. What a keystroke *means* — ghost text, the
//! guard, live WPM — belongs to whatever is receiving the keystrokes, and that
//! is the UI.

pub mod catalog;
pub mod coach;
pub mod design;
pub mod generate;
pub mod llm;
pub mod runner;
pub mod stats;
pub mod store;
pub mod streaks;
pub mod types;

use anyhow::Result;
use serde::{Deserialize, Serialize};

pub use coach::{CoachContext, Turn};
pub use design::{DesignRequest, DesignTask};
pub use generate::{
    GenerateOptions, GenerateProgress, GenerateReport, GeneratedProblem, LessonRequest,
    Verification,
};
pub use llm::{LlmConfig, LlmStatus, Provider};
pub use runner::{TestRun, Toolchain};
pub use stats::{
    compute_stats, design_progress, pattern_progress, problem_progress, weak_topics,
    DesignProgress, PatternProgress, PerformanceStats, ProblemProgress, TopicStat,
};
pub use store::{Goal, Settings};
pub use streaks::{compute_goal_progress, compute_streaks, DayActivity, GoalProgress, StreakStats};
pub use types::{
    CategoryInfo, Coverage, DesignBrief, DesignRecord, Difficulty, Exercise, Grade, Implementation,
    ItemVerdict, Language, Lesson, Metrics, Mode, PatternInfo, Problem, RubricItem, SessionRecord,
};

/// Days of history the activity calendar covers.
const ACTIVITY_DAYS: u32 = 30;

/// A problem as the catalogue lists it: everything but the code.
///
/// The starter, the solution and the tests are deliberately left out. The list
/// is 13 problems today and will not stay that way, and the solution is the
/// one thing a trainer must not hand over before it is asked for.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProblemSummary {
    pub id: String,
    pub title: String,
    pub difficulty: Difficulty,
    pub topics: Vec<String>,
    pub pattern: Option<String>,
    pub source: String,
    /// Languages it can be practised in.
    pub languages: Vec<Language>,
    pub has_hint: bool,
    pub progress: Option<ProblemProgress>,
    /// The lesson that explains this problem's pattern, when there is one.
    pub lesson_id: Option<String>,
}

/// A lesson as the Learn list shows it: no sections, no code.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LessonSummary {
    pub id: String,
    pub category: String,
    pub title: String,
    pub summary: String,
    pub pattern: Option<String>,
    pub practice: Vec<String>,
    pub sections: usize,
}

/// Everything the Train view needs to paint itself, in one call.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub settings: Settings,
    pub patterns: Vec<PatternInfo>,
    pub problems: Vec<ProblemSummary>,
    pub pattern_progress: Vec<PatternProgress>,
    pub stats: PerformanceStats,
    pub streaks: StreakStats,
    pub goal: GoalProgress,
    pub activity: Vec<DayActivity>,
    pub weak_topics: Vec<String>,
}

pub fn overview(now_ms: i64) -> Overview {
    let settings = store::read_settings();
    let records = store::read_history();
    let progress = problem_progress(&records);
    let problems = catalog::all_problems()
        .into_iter()
        .map(|p| ProblemSummary {
            languages: p.languages(),
            has_hint: p.hint.is_some(),
            progress: progress.get(&p.id).cloned(),
            lesson_id: catalog::lesson_for_problem(&p.id).map(|l| l.id),
            id: p.id,
            title: p.title,
            difficulty: p.difficulty,
            topics: p.topics,
            pattern: p.pattern,
            source: p.source,
        })
        .collect();

    Overview {
        patterns: catalog::patterns(),
        problems,
        pattern_progress: pattern_progress(&records),
        stats: compute_stats(&records),
        streaks: compute_streaks(&records, now_ms),
        goal: compute_goal_progress(&records, settings.goal, now_ms),
        activity: streaks::recent_activity(&records, ACTIVITY_DAYS, now_ms),
        weak_topics: weak_topics(&records, 3),
        settings,
    }
}

pub fn lessons() -> Vec<LessonSummary> {
    catalog::all_lessons()
        .into_iter()
        .map(|l| LessonSummary {
            sections: l.sections.len(),
            id: l.id,
            category: l.category,
            title: l.title,
            summary: l.summary,
            pattern: l.pattern,
            practice: l.practice,
        })
        .collect()
}

/// A brief as the design list shows it: no scenario, no rubric, no notes.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignSummary {
    pub id: String,
    pub title: String,
    pub category: String,
    pub difficulty: Difficulty,
    pub topics: Vec<String>,
    pub source: String,
    /// How many points the answer will be judged on.
    pub rubric_points: usize,
    pub progress: Option<DesignProgress>,
}

pub fn designs() -> Vec<DesignSummary> {
    let progress = design_progress(&store::read_design_history());
    catalog::all_designs()
        .into_iter()
        .map(|b| DesignSummary {
            rubric_points: b.rubric.len(),
            progress: progress.get(&b.id).cloned(),
            id: b.id,
            title: b.title,
            category: b.category,
            difficulty: b.difficulty,
            topics: b.topics,
            source: b.source,
        })
        .collect()
}

/// What the UI reports when a design session is filed.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishedDesign {
    pub brief_id: String,
    pub started_at: i64,
    pub duration_ms: i64,
    /// The last grade the answer was given. The score is recomputed from its
    /// verdicts here rather than trusted, for the same reason the grader is
    /// never asked for a number: one place decides what a rubric is worth.
    pub grade: Grade,
    pub revisions: u32,
    pub revealed: bool,
    pub words: usize,
}

/// Persist a graded design session and hand back the refreshed list.
pub fn record_design(finished: FinishedDesign) -> Result<Vec<DesignSummary>> {
    let brief = catalog::find_design(&finished.brief_id)
        .ok_or_else(|| anyhow::anyhow!("no design brief with id \"{}\"", finished.brief_id))?;
    let grade = finished.grade;
    let record = DesignRecord {
        id: format!("{}-{}", finished.started_at, brief.id),
        brief_id: brief.id.clone(),
        brief_title: brief.title.clone(),
        category: brief.category.clone(),
        difficulty: brief.difficulty,
        started_at: finished.started_at,
        duration_ms: finished.duration_ms.max(0),
        score: Grade::score_of(&grade.items),
        covered: grade.count(Coverage::Covered),
        partial: grade.count(Coverage::Partial),
        missing: grade.count(Coverage::Missing),
        revisions: finished.revisions,
        revealed: finished.revealed,
        words: finished.words,
    };
    store::append_design_record(record)?;
    Ok(designs())
}

/// What the UI reports when a session ends.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FinishedSession {
    pub problem_id: String,
    pub language: Language,
    pub mode: Mode,
    pub started_at: i64,
    pub duration_ms: i64,
    pub metrics: Metrics,
}

/// Persist a finished session and hand back the refreshed view.
pub fn record_session(finished: FinishedSession, now_ms: i64) -> Result<Overview> {
    let problem = catalog::find_problem(&finished.problem_id)
        .ok_or_else(|| anyhow::anyhow!("no problem with id \"{}\"", finished.problem_id))?;
    let (title, _, _) = problem.localised(&store::read_settings().locale);
    let record = SessionRecord {
        id: format!("{}-{}", finished.started_at, finished.problem_id),
        exercise_id: format!("{}-{}", problem.id, finished.language.suffix()),
        exercise_title: title,
        problem_id: problem.id.clone(),
        language: finished.language,
        difficulty: problem.difficulty,
        topics: problem.topics.clone(),
        pattern: problem.pattern.clone(),
        mode: finished.mode,
        started_at: finished.started_at,
        duration_ms: finished.duration_ms.max(0),
        metrics: finished.metrics,
    };
    store::append_record(record)?;
    Ok(overview(now_ms))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_catalogue_summary_never_carries_a_solution() {
        // Serialising the summary is what crosses to the UI; the solution must
        // not be anywhere in it.
        let raw = serde_json::to_string(&ProblemSummary {
            id: "two-sum".into(),
            title: "Two Sum".into(),
            difficulty: Difficulty::Easy,
            topics: vec![],
            pattern: None,
            source: "builtin".into(),
            languages: vec![Language::Typescript],
            has_hint: true,
            progress: None,
            lesson_id: None,
        })
        .unwrap();
        assert!(!raw.contains("solution"));
        assert!(!raw.contains("starter"));
    }

    #[test]
    fn lesson_summaries_cover_the_bundled_lessons() {
        let all = lessons();
        assert!(all.len() >= 80);
        assert!(all.iter().all(|l| l.sections > 0));
    }
}
