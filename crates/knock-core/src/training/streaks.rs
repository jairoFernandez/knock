//! Practice days, streaks, and progress against the daily goal.
//!
//! Pure on purpose: records and a clock in, numbers out. Nothing here touches
//! the store, so the app, the CLI and an agent over MCP all report the same
//! figures from the same function instead of each computing its own.

use chrono::{Duration, Local, NaiveDate, TimeZone};
use serde::{Deserialize, Serialize};

use super::store::Goal;
use super::types::SessionRecord;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreakStats {
    pub current: u32,
    pub best: u32,
    pub last_practice_day: Option<String>,
    pub practised_today: bool,
    pub total_days: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct GoalProgress {
    pub goal: Goal,
    pub problems: u32,
    pub minutes: u32,
    pub problems_met: bool,
    pub minutes_met: bool,
    pub met: bool,
    pub percent: u32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DayActivity {
    pub day: String,
    pub problems: u32,
    pub minutes: u32,
}

/// A day is a **local** calendar day.
///
/// Practising at 23:50 and again at 00:10 is two days to the person who did it
/// and one long night to UTC. The streak belongs to the user, so it follows
/// their clock. A streak that shifts when they change timezone is the better
/// side of that trade: the alternative disagrees with their calendar daily.
pub fn day_key(at_ms: i64) -> String {
    local_date(at_ms).format("%Y-%m-%d").to_string()
}

fn local_date(at_ms: i64) -> NaiveDate {
    Local
        .timestamp_millis_opt(at_ms)
        .single()
        // A timestamp that is ambiguous or out of range (a DST fold, or junk in
        // a hand-edited history) still has to land on some day; the epoch is
        // the one choice that cannot be mistaken for real practice.
        .map(|dt| dt.date_naive())
        .unwrap_or_else(|| {
            Local
                .timestamp_millis_opt(0)
                .single()
                .map(|dt| dt.date_naive())
                .unwrap_or_default()
        })
}

/// Midnight to midnight, local, around `at_ms`. Used to bound "today".
pub fn day_bounds(at_ms: i64) -> (i64, i64) {
    let date = local_date(at_ms);
    let start = Local
        .from_local_datetime(&date.and_hms_opt(0, 0, 0).unwrap())
        // Midnight does not exist on a spring-forward day in some zones; the
        // earliest valid instant is the start of that day for our purposes.
        .earliest()
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(at_ms);
    let next = date + Duration::days(1);
    let end = Local
        .from_local_datetime(&next.and_hms_opt(0, 0, 0).unwrap())
        .earliest()
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(start + 86_400_000);
    (start, end)
}

/// The day key `days` away from `key`.
fn shift_day(key: &str, days: i64) -> String {
    match NaiveDate::parse_from_str(key, "%Y-%m-%d") {
        Ok(date) => (date + Duration::days(days)).format("%Y-%m-%d").to_string(),
        Err(_) => key.to_string(),
    }
}

/// Whether a session counts as practice.
///
/// A finished session counts, passing or not. Requiring a pass would mean a day
/// spent failing at a hard problem breaks the streak, which punishes exactly
/// the behaviour the trainer exists to encourage. The floor only stops opening
/// and immediately closing an exercise from counting as a day.
pub fn counts(record: &SessionRecord) -> bool {
    record.metrics.typed_chars > 0
}

/// The distinct local days the user practised on, ascending.
pub fn practice_days(records: &[SessionRecord]) -> Vec<String> {
    let mut days: Vec<String> = records
        .iter()
        .filter(|r| counts(r))
        .map(|r| day_key(r.started_at))
        .collect();
    days.sort();
    days.dedup();
    days
}

/// Current and best streak, in days.
///
/// The current streak counts back from today; a day with no practice *yet*
/// does not break it until it is over, so the streak stays intact all day
/// rather than reading zero every morning. That is why yesterday is an
/// acceptable anchor.
pub fn compute_streaks(records: &[SessionRecord], now_ms: i64) -> StreakStats {
    let days = practice_days(records);
    if days.is_empty() {
        return StreakStats {
            current: 0,
            best: 0,
            last_practice_day: None,
            practised_today: false,
            total_days: 0,
        };
    }

    let present: std::collections::HashSet<&str> = days.iter().map(String::as_str).collect();
    let today = day_key(now_ms);
    let yesterday = shift_day(&today, -1);

    let mut current = 0;
    let mut cursor = if present.contains(today.as_str()) {
        Some(today.clone())
    } else if present.contains(yesterday.as_str()) {
        Some(yesterday)
    } else {
        None
    };
    while let Some(day) = cursor {
        if !present.contains(day.as_str()) {
            break;
        }
        current += 1;
        cursor = Some(shift_day(&day, -1));
    }

    let mut best = 0;
    let mut run = 0;
    let mut previous: Option<&String> = None;
    for day in &days {
        run = match previous {
            Some(prev) if shift_day(day, -1) == *prev => run + 1,
            _ => 1,
        };
        if run > best {
            best = run;
        }
        previous = Some(day);
    }

    StreakStats {
        current,
        best,
        last_practice_day: days.last().cloned(),
        practised_today: present.contains(today.as_str()),
        total_days: days.len() as u32,
    }
}

/// Progress against the daily goal.
///
/// Either half satisfies it: some days are one hard problem over half an hour,
/// others six quick drills. Demanding both would make the goal describe a kind
/// of session rather than a day's work.
pub fn compute_goal_progress(records: &[SessionRecord], goal: Goal, now_ms: i64) -> GoalProgress {
    let (start, end) = day_bounds(now_ms);
    let today: Vec<&SessionRecord> = records
        .iter()
        .filter(|r| r.started_at >= start && r.started_at < end && counts(r))
        .collect();

    let problems = today.len() as u32;
    let minutes =
        (today.iter().map(|r| r.duration_ms).sum::<i64>() as f64 / 60_000.0).round() as u32;

    let problems_met = goal.problems > 0 && problems >= goal.problems;
    let minutes_met = goal.minutes > 0 && minutes >= goal.minutes;
    // Whichever half is closest to done: the bar should show the target the
    // user is about to hit, not an average of two unrelated ones.
    let by_problems = if goal.problems > 0 {
        problems as f64 / goal.problems as f64
    } else {
        0.0
    };
    let by_minutes = if goal.minutes > 0 {
        minutes as f64 / goal.minutes as f64
    } else {
        0.0
    };
    let percent = (by_problems.max(by_minutes) * 100.0).round().min(100.0) as u32;

    GoalProgress {
        goal,
        problems,
        minutes,
        problems_met,
        minutes_met,
        met: problems_met || minutes_met,
        percent,
    }
}

/// Practice per day over a recent window, oldest first, including the empty
/// days — a calendar with holes in it is the point.
pub fn recent_activity(records: &[SessionRecord], days: u32, now_ms: i64) -> Vec<DayActivity> {
    let mut by_day: std::collections::HashMap<String, (u32, f64)> =
        std::collections::HashMap::new();
    for r in records.iter().filter(|r| counts(r)) {
        let entry = by_day.entry(day_key(r.started_at)).or_insert((0, 0.0));
        entry.0 += 1;
        entry.1 += r.duration_ms as f64 / 60_000.0;
    }

    let today = day_key(now_ms);
    (0..days)
        .rev()
        .map(|i| {
            let day = shift_day(&today, -(i as i64));
            let (problems, minutes) = by_day.get(&day).copied().unwrap_or((0, 0.0));
            DayActivity {
                day,
                problems,
                minutes: minutes.round() as u32,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::training::types::{Difficulty, Language, Metrics, Mode};

    /// A record that counts as practice, started `day` at noon local.
    fn at(day: &str, minutes: i64) -> SessionRecord {
        let date = NaiveDate::parse_from_str(day, "%Y-%m-%d").unwrap();
        let started = Local
            .from_local_datetime(&date.and_hms_opt(12, 0, 0).unwrap())
            .single()
            .unwrap()
            .timestamp_millis();
        SessionRecord {
            id: format!("{day}-{minutes}"),
            exercise_id: "two-sum-ts".into(),
            exercise_title: "Two Sum".into(),
            problem_id: "two-sum".into(),
            language: Language::Typescript,
            difficulty: Difficulty::Easy,
            topics: vec!["array".into()],
            pattern: Some("arrays-hashing".into()),
            mode: Mode::TypingTarget,
            started_at: started,
            duration_ms: minutes * 60_000,
            metrics: Metrics {
                typed_chars: 120,
                accuracy: 1.0,
                ..Metrics::default()
            },
        }
    }

    fn noon(day: &str) -> i64 {
        at(day, 1).started_at
    }

    #[test]
    fn a_day_is_a_local_calendar_day() {
        let day = "2026-03-10";
        assert_eq!(day_key(noon(day)), day);
        let (start, end) = day_bounds(noon(day));
        assert!(start <= noon(day) && noon(day) < end);
        assert_eq!(day_key(start), day);
        assert_eq!(day_key(end - 1), day);
        assert_eq!(day_key(end), "2026-03-11");
    }

    #[test]
    fn consecutive_days_make_a_streak() {
        let records = vec![
            at("2026-03-08", 10),
            at("2026-03-09", 10),
            at("2026-03-10", 10),
        ];
        let s = compute_streaks(&records, noon("2026-03-10"));
        assert_eq!((s.current, s.best, s.total_days), (3, 3, 3));
        assert!(s.practised_today);
        assert_eq!(s.last_practice_day.as_deref(), Some("2026-03-10"));
    }

    #[test]
    fn today_without_practice_does_not_break_the_streak_yet() {
        let records = vec![at("2026-03-08", 10), at("2026-03-09", 10)];
        let s = compute_streaks(&records, noon("2026-03-10"));
        assert_eq!(s.current, 2, "yesterday is an acceptable anchor");
        assert!(!s.practised_today);
        // One more empty day and it is genuinely broken.
        assert_eq!(compute_streaks(&records, noon("2026-03-11")).current, 0);
    }

    #[test]
    fn a_gap_keeps_the_best_run_and_resets_the_current_one() {
        let records = vec![
            at("2026-03-01", 10),
            at("2026-03-02", 10),
            at("2026-03-03", 10),
            at("2026-03-09", 10),
        ];
        let s = compute_streaks(&records, noon("2026-03-09"));
        assert_eq!((s.current, s.best), (1, 3));
    }

    #[test]
    fn a_session_with_no_typing_is_not_a_practice_day() {
        let mut idle = at("2026-03-10", 1);
        idle.metrics.typed_chars = 0;
        let s = compute_streaks(&[idle], noon("2026-03-10"));
        assert_eq!((s.current, s.total_days), (0, 0));
    }

    #[test]
    fn two_sessions_on_one_day_are_one_day() {
        let records = vec![at("2026-03-10", 5), at("2026-03-10", 7)];
        assert_eq!(practice_days(&records), vec!["2026-03-10"]);
    }

    #[test]
    fn either_half_of_the_goal_satisfies_it() {
        let goal = Goal {
            problems: 2,
            minutes: 30,
        };
        let now = noon("2026-03-10");

        let by_minutes = vec![at("2026-03-10", 35)];
        let g = compute_goal_progress(&by_minutes, goal, now);
        assert!(g.met && g.minutes_met && !g.problems_met);
        assert_eq!(g.percent, 100);

        let by_problems = vec![at("2026-03-10", 2), at("2026-03-10", 3)];
        let g = compute_goal_progress(&by_problems, goal, now);
        assert!(g.met && g.problems_met && !g.minutes_met);

        let neither = vec![at("2026-03-10", 3)];
        let g = compute_goal_progress(&neither, goal, now);
        assert!(!g.met);
        assert_eq!(g.problems, 1);
        assert_eq!(g.percent, 50, "the closer half drives the bar");
    }

    #[test]
    fn yesterdays_work_does_not_count_towards_todays_goal() {
        let g = compute_goal_progress(&[at("2026-03-09", 60)], Goal::default(), noon("2026-03-10"));
        assert_eq!((g.problems, g.minutes, g.met), (0, 0, false));
    }

    #[test]
    fn activity_includes_the_empty_days() {
        let records = vec![
            at("2026-03-08", 12),
            at("2026-03-10", 6),
            at("2026-03-10", 6),
        ];
        let days = recent_activity(&records, 4, noon("2026-03-10"));
        let got: Vec<(&str, u32, u32)> = days
            .iter()
            .map(|d| (d.day.as_str(), d.problems, d.minutes))
            .collect();
        assert_eq!(
            got,
            [
                ("2026-03-07", 0, 0),
                ("2026-03-08", 1, 12),
                ("2026-03-09", 0, 0),
                ("2026-03-10", 2, 12),
            ]
        );
    }
}
