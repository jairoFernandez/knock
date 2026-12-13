//! What the history adds up to: overall performance, the topics that keep
//! going wrong, and per-problem progress for the catalogue.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

use super::catalog;
use super::types::{DesignRecord, SessionRecord};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TopicStat {
    pub topic: String,
    pub attempts: u32,
    pub pass_rate: f64,
    pub avg_accuracy: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecentPoint {
    pub at: i64,
    pub wpm: u64,
    pub accuracy: f64,
    pub passed: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PerformanceStats {
    pub total_sessions: u32,
    pub total_practice_ms: i64,
    pub avg_wpm: u64,
    pub avg_accuracy: f64,
    pub best_wpm: u64,
    pub pass_rate: f64,
    pub weakest_topics: Vec<TopicStat>,
    pub recent: Vec<RecentPoint>,
}

/// Per-problem progress, as the catalogue shows it.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProblemProgress {
    pub problem_id: String,
    pub attempts: u32,
    pub solved: bool,
    pub best_wpm: Option<u64>,
    pub last_attempt_at: Option<i64>,
}

/// Per-brief progress for the design list: the score to beat, and the last one.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DesignProgress {
    pub brief_id: String,
    pub attempts: u32,
    pub best_score: u8,
    pub last_score: u8,
    pub last_attempt_at: Option<i64>,
}

pub fn design_progress(records: &[DesignRecord]) -> HashMap<String, DesignProgress> {
    let mut out: HashMap<String, DesignProgress> = HashMap::new();
    for r in records {
        let entry = out
            .entry(r.brief_id.clone())
            .or_insert_with(|| DesignProgress {
                brief_id: r.brief_id.clone(),
                attempts: 0,
                best_score: 0,
                last_score: 0,
                last_attempt_at: None,
            });
        entry.attempts += 1;
        entry.best_score = entry.best_score.max(r.score);
        // The latest attempt wins the "last" slot whatever order the file is
        // read in, so a record appended out of order cannot rewrite history.
        if entry.last_attempt_at.unwrap_or(i64::MIN) <= r.started_at {
            entry.last_score = r.score;
        }
        entry.last_attempt_at = Some(
            entry
                .last_attempt_at
                .map_or(r.started_at, |p| p.max(r.started_at)),
        );
    }
    out
}

/// Per-pattern progress, for the catalogue's group headers.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PatternProgress {
    pub pattern: String,
    pub total: u32,
    pub solved: u32,
    pub attempted: u32,
}

pub fn compute_stats(records: &[SessionRecord]) -> PerformanceStats {
    if records.is_empty() {
        return PerformanceStats::default();
    }

    let total_practice_ms = records.iter().map(|r| r.duration_ms).sum();
    // Average over sessions where the user actually typed: one abandoned after
    // two keystrokes would otherwise drag the mean to zero.
    let typed: Vec<&SessionRecord> = records
        .iter()
        .filter(|r| r.metrics.typed_chars > 0)
        .collect();
    let avg_wpm = if typed.is_empty() {
        0
    } else {
        (typed.iter().map(|r| r.metrics.wpm).sum::<u64>() as f64 / typed.len() as f64).round()
            as u64
    };
    let avg_accuracy = if typed.is_empty() {
        0.0
    } else {
        typed.iter().map(|r| r.metrics.accuracy).sum::<f64>() / typed.len() as f64
    };

    let mut by_topic: HashMap<&str, (u32, u32, f64)> = HashMap::new();
    for r in records {
        for topic in &r.topics {
            let entry = by_topic.entry(topic.as_str()).or_insert((0, 0, 0.0));
            entry.0 += 1;
            if r.metrics.passed {
                entry.1 += 1;
            }
            entry.2 += r.metrics.accuracy;
        }
    }
    let mut weakest_topics: Vec<TopicStat> = by_topic
        .into_iter()
        .map(|(topic, (attempts, passes, accuracy_sum))| TopicStat {
            topic: topic.to_string(),
            attempts,
            pass_rate: passes as f64 / attempts as f64,
            avg_accuracy: accuracy_sum / attempts as f64,
        })
        .collect();
    // Pass rate first, then accuracy: failing beats sloppy typing.
    weakest_topics.sort_by(|a, b| {
        a.pass_rate
            .total_cmp(&b.pass_rate)
            .then(a.avg_accuracy.total_cmp(&b.avg_accuracy))
            .then(a.topic.cmp(&b.topic))
    });
    weakest_topics.truncate(8);

    let passes = records.iter().filter(|r| r.metrics.passed).count();
    let recent_from = records.len().saturating_sub(30);

    PerformanceStats {
        total_sessions: records.len() as u32,
        total_practice_ms,
        avg_wpm,
        avg_accuracy,
        best_wpm: records.iter().map(|r| r.metrics.wpm).max().unwrap_or(0),
        pass_rate: passes as f64 / records.len() as f64,
        weakest_topics,
        recent: records[recent_from..]
            .iter()
            .map(|r| RecentPoint {
                at: r.started_at,
                wpm: r.metrics.wpm,
                accuracy: r.metrics.accuracy,
                passed: r.metrics.passed,
            })
            .collect(),
    }
}

/// Topics worth drilling next: the weakest ones with enough attempts to be a
/// signal rather than noise.
pub fn weak_topics(records: &[SessionRecord], limit: usize) -> Vec<String> {
    compute_stats(records)
        .weakest_topics
        .into_iter()
        .filter(|t| t.attempts >= 2 && (t.pass_rate < 0.8 || t.avg_accuracy < 0.9))
        .take(limit)
        .map(|t| t.topic)
        .collect()
}

/// Progress for every problem that has been attempted, keyed by problem id.
pub fn problem_progress(records: &[SessionRecord]) -> HashMap<String, ProblemProgress> {
    let mut out: HashMap<String, ProblemProgress> = HashMap::new();
    for r in records {
        // Older records may predate `problem_id`; derive it from the exercise
        // id, which has carried the language suffix from the start.
        let id = if r.problem_id.is_empty() {
            catalog::problem_id_of(&r.exercise_id)
        } else {
            r.problem_id.clone()
        };
        let entry = out.entry(id.clone()).or_insert_with(|| ProblemProgress {
            problem_id: id,
            attempts: 0,
            solved: false,
            best_wpm: None,
            last_attempt_at: None,
        });
        entry.attempts += 1;
        entry.solved = entry.solved || r.metrics.passed;
        entry.best_wpm = Some(
            entry
                .best_wpm
                .map_or(r.metrics.wpm, |b| b.max(r.metrics.wpm)),
        );
        entry.last_attempt_at = Some(
            entry
                .last_attempt_at
                .map_or(r.started_at, |p| p.max(r.started_at)),
        );
    }
    out
}

/// Progress per pattern across the whole catalogue, so a group header can read
/// "3/7" without the UI counting problems itself.
pub fn pattern_progress(records: &[SessionRecord]) -> Vec<PatternProgress> {
    let progress = problem_progress(records);
    let mut out: Vec<PatternProgress> = Vec::new();
    for problem in catalog::all_problems() {
        let pattern = problem
            .pattern
            .clone()
            .unwrap_or_else(|| "other".to_string());
        let slot = match out.iter_mut().find(|p| p.pattern == pattern) {
            Some(slot) => slot,
            None => {
                out.push(PatternProgress {
                    pattern,
                    total: 0,
                    solved: 0,
                    attempted: 0,
                });
                out.last_mut().expect("just pushed")
            }
        };
        slot.total += 1;
        if let Some(p) = progress.get(&problem.id) {
            slot.attempted += 1;
            if p.solved {
                slot.solved += 1;
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::training::types::{Difficulty, Language, Metrics, Mode};

    fn record(
        problem: &str,
        topics: &[&str],
        wpm: u64,
        accuracy: f64,
        passed: bool,
    ) -> SessionRecord {
        SessionRecord {
            id: format!("{problem}-{wpm}"),
            exercise_id: format!("{problem}-ts"),
            exercise_title: problem.to_string(),
            problem_id: problem.to_string(),
            language: Language::Typescript,
            difficulty: Difficulty::Easy,
            topics: topics.iter().map(|t| t.to_string()).collect(),
            pattern: Some("arrays-hashing".into()),
            mode: Mode::TypingTarget,
            started_at: 1_700_000_000_000,
            duration_ms: 120_000,
            metrics: Metrics {
                typed_chars: 300,
                wpm,
                accuracy,
                passed,
                ..Metrics::default()
            },
        }
    }

    #[test]
    fn an_empty_history_has_no_stats_rather_than_dividing_by_zero() {
        let stats = compute_stats(&[]);
        assert_eq!(stats, PerformanceStats::default());
        assert_eq!(stats.avg_wpm, 0);
        assert!(stats.weakest_topics.is_empty());
    }

    #[test]
    fn averages_ignore_a_session_with_no_typing() {
        let mut idle = record("abandoned", &["array"], 0, 1.0, false);
        idle.metrics.typed_chars = 0;
        let records = vec![record("two-sum", &["array"], 40, 1.0, true), idle];
        let stats = compute_stats(&records);
        assert_eq!(stats.avg_wpm, 40, "the abandoned session must not halve it");
        assert_eq!(stats.total_sessions, 2);
        assert_eq!(stats.pass_rate, 0.5);
    }

    #[test]
    fn the_weakest_topic_is_the_one_that_keeps_failing() {
        let records = vec![
            record("a", &["graph"], 30, 1.0, false),
            record("b", &["graph"], 30, 1.0, false),
            record("c", &["array"], 30, 0.8, true),
            record("d", &["array"], 30, 0.8, true),
        ];
        let stats = compute_stats(&records);
        assert_eq!(stats.weakest_topics[0].topic, "graph");
        assert_eq!(stats.weakest_topics[0].pass_rate, 0.0);
        // Sloppy but passing still ranks as weak, just below failing.
        assert_eq!(weak_topics(&records, 3), vec!["graph", "array"]);
    }

    #[test]
    fn one_attempt_is_not_enough_to_call_a_topic_weak() {
        let records = vec![record("a", &["graph"], 30, 0.5, false)];
        assert!(weak_topics(&records, 3).is_empty());
    }

    #[test]
    fn per_problem_progress_keeps_the_best_run_and_remembers_a_pass() {
        let records = vec![
            record("two-sum", &["array"], 30, 0.9, false),
            record("two-sum", &["array"], 55, 1.0, true),
            record("two-sum", &["array"], 41, 1.0, false),
        ];
        let progress = problem_progress(&records);
        let p = &progress["two-sum"];
        assert_eq!(p.attempts, 3);
        assert!(p.solved, "a later failure does not unsolve a problem");
        assert_eq!(p.best_wpm, Some(55));
    }

    #[test]
    fn progress_falls_back_to_the_exercise_id_on_older_records() {
        let mut old = record("two-sum", &["array"], 30, 1.0, true);
        old.problem_id = String::new();
        let progress = problem_progress(&[old]);
        assert!(progress.contains_key("two-sum"));
    }

    #[test]
    fn pattern_progress_counts_against_the_whole_catalogue() {
        let progress = pattern_progress(&[record("two-sum", &["array"], 30, 1.0, true)]);
        let arrays = progress
            .iter()
            .find(|p| p.pattern == "arrays-hashing")
            .expect("the catalogue has arrays & hashing problems");
        assert!(arrays.total >= 1);
        assert_eq!(arrays.solved, 1);
        assert_eq!(arrays.attempted, 1);
        // Patterns nobody touched are still listed, at zero.
        assert!(progress.iter().any(|p| p.attempted == 0));
    }
}
