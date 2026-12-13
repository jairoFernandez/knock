//! Design practice: the part of the work you cannot type out.
//!
//! A brief has no tests, so the rubric takes their place. The model judges the
//! answer point by point and the score is computed here from those verdicts —
//! never taken from the model, which would put a different number on the same
//! answer each time and make two attempts incomparable.

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::generate::{base36, clip, root, string_list, text, GenerateProgress};
use super::llm::{self, ChatOptions, Message};
use super::types::{Coverage, DesignBrief, Difficulty, Grade, ItemVerdict, RubricItem};
use super::{catalog, store};

/// Attempts a generated brief gets before the request is given up on.
pub const MAX_DESIGN_ATTEMPTS: u32 = 3;

/// A generated brief has to be able to tell a good answer from a vague one, so
/// its own reference notes are graded against its own rubric and have to clear
/// this, and a deliberately empty answer has to stay under `SHALLOW_CEILING`.
const REFERENCE_FLOOR: u8 = 70;
const SHALLOW_CEILING: u8 = 45;

/// The vague answer every rubric must reject. Nothing in it is wrong; nothing
/// in it is an answer either, which is exactly the distinction being tested.
const SHALLOW_ANSWER: &str = "Put a load balancer in front of a few stateless servers and keep the data in a database. Add a cache for the hot reads and a queue for the slow work. Scale horizontally as traffic grows, add monitoring and alerts, and make sure everything is highly available with replication and backups.";

const GRADER_SYSTEM: &str = "You are a staff engineer reviewing a colleague's design, point by point against a rubric. You output ONLY valid JSON — no prose, no markdown fences.

You judge what the answer actually says. A point is covered when the answer makes a specific, defensible choice about it; partial when it names the issue without deciding or without a reason; missing when the answer does not address it at all. Generic good practice — \"add a cache\", \"use a queue\", \"make it highly available\" — is not a decision: it names a tool, not a trade-off. Never credit a point because the answer sounds confident, and never penalise a choice for being different from the one you would make: a defended trade-off is a covered point even when you disagree with it.";

const AUTHOR_SYSTEM: &str = "You write system-design and architecture exercises as JSON. You output ONLY valid JSON, no prose around it. You write briefs that have real trade-offs in them, not quizzes with one right answer.";

/// What the UI asks for when it wants a new brief.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignRequest {
    /// The system or the situation to design around.
    pub topic: String,
    /// `system-design` or `architecture`.
    pub category: String,
    #[serde(default)]
    pub difficulty: Option<Difficulty>,
}

/// A brief as the UI receives it to work on: everything but the notes.
///
/// The reference notes are this exercise's solution, and the trainer's rule is
/// the same here as it is for a problem — the answer is handed over when it is
/// asked for, not when the exercise is opened.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignTask {
    pub id: String,
    pub title: String,
    pub category: String,
    pub difficulty: Difficulty,
    pub scenario: String,
    pub requirements: Vec<String>,
    pub constraints: Vec<String>,
    pub rubric: Vec<RubricItem>,
    pub topics: Vec<String>,
    pub source: String,
}

impl From<DesignBrief> for DesignTask {
    fn from(b: DesignBrief) -> Self {
        DesignTask {
            id: b.id,
            title: b.title,
            category: b.category,
            difficulty: b.difficulty,
            scenario: b.scenario,
            requirements: b.requirements,
            constraints: b.constraints,
            rubric: b.rubric,
            topics: b.topics,
            source: b.source,
        }
    }
}

fn grade_prompt(brief: &DesignBrief, answer: &str, locale: &str) -> String {
    let rubric = brief
        .rubric
        .iter()
        .map(|item| format!("- id \"{}\" — {}: {}", item.id, item.title, item.detail))
        .collect::<Vec<_>>()
        .join("\n");
    let requirements = bullets(&brief.requirements);
    let constraints = bullets(&brief.constraints);
    // The grader writes to the person practising, so it answers in their
    // language. The rubric ids stay as they are: they are keys, not prose.
    let language = if locale.is_empty() || locale.starts_with("en") {
        String::new()
    } else {
        format!(
            "\n\nWrite every comment, strength, gap and question in the language with code \"{locale}\". The \"id\" values are keys and stay exactly as given.",
        )
    };
    format!(
        "Brief: {title}

{scenario}

Requirements:
{requirements}

Constraints:
{constraints}

Rubric — judge each of these, and nothing else:
{rubric}

The answer to judge, between the markers:

<<<ANSWER
{answer}
ANSWER>>>

Return JSON:
{{
  \"items\": [{{ \"id\": \"<a rubric id above>\", \"verdict\": \"covered\" | \"partial\" | \"missing\", \"comment\": \"what the answer said about this point, and what it left out\" }}],
  \"strengths\": [\"…\"],
  \"gaps\": [\"the most important thing missing, first\"],
  \"questions\": [\"what you would ask next, as an interviewer\"],
  \"summary\": \"two sentences: where this answer stands\"
}}

One item per rubric id, using that exact id. Do not invent points that are not
in the rubric, do not score the answer as a number, and do not write the answer
for them — a gap says what is missing, not how to fix it.{language}",
        title = brief.title,
        scenario = clip(brief.scenario.trim(), 2_000),
        answer = clip(answer.trim(), 12_000),
    )
}

fn bullets(items: &[String]) -> String {
    if items.is_empty() {
        return "- (none given)".to_string();
    }
    items
        .iter()
        .map(|r| format!("- {r}"))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Turn one grader reply into a grade, or say what is wrong with it.
pub fn normalize_grade(raw: &Value, brief: &DesignBrief) -> Result<Grade> {
    let replied: Vec<&Value> = raw
        .get("items")
        .or_else(|| raw.get("rubric"))
        .and_then(Value::as_array)
        .map(|a| a.iter().collect())
        .unwrap_or_default();
    if replied.is_empty() {
        bail!("the grader returned no verdicts");
    }

    // Walk the brief's rubric, not the reply: a grader that skips a point or
    // invents one must not change what the answer was judged on.
    let items: Vec<ItemVerdict> = brief
        .rubric
        .iter()
        .enumerate()
        .map(|(i, item)| {
            let found = replied
                .iter()
                .find(|r| text(r, &["id"]).trim() == item.id)
                .or_else(|| {
                    replied
                        .iter()
                        .find(|r| text(r, &["title"]).trim().eq_ignore_ascii_case(&item.title))
                })
                .or_else(|| {
                    // Some models answer in rubric order without the ids.
                    replied.get(i).filter(|r| {
                        text(r, &["id"]).trim().is_empty() && text(r, &["title"]).trim().is_empty()
                    })
                });
            match found {
                Some(r) => ItemVerdict {
                    id: item.id.clone(),
                    title: item.title.clone(),
                    verdict: Coverage::from_id(&text(r, &["verdict", "coverage", "status"]))
                        .unwrap_or(Coverage::Missing),
                    comment: clip(text(r, &["comment", "note", "reason"]).trim(), 600),
                },
                None => ItemVerdict {
                    id: item.id.clone(),
                    title: item.title.clone(),
                    verdict: Coverage::Missing,
                    comment: String::new(),
                },
            }
        })
        .collect();

    Ok(Grade {
        score: Grade::score_of(&items),
        items,
        strengths: list(raw, "strengths"),
        gaps: list(raw, "gaps"),
        questions: list(raw, "questions"),
        summary: clip(text(raw, &["summary", "verdict"]).trim(), 800),
    })
}

/// A model asked for three bullets sometimes sends thirty. Keep the first few,
/// trimmed: the UI shows them as a list beside the rubric, not as an essay.
fn list(raw: &Value, key: &str) -> Vec<String> {
    string_list(raw, key)
        .into_iter()
        .filter(|s| !s.trim().is_empty())
        .map(|s| clip(s.trim(), 400))
        .take(6)
        .collect()
}

/// Judge one answer. An empty answer never reaches the model.
pub async fn grade(brief: &DesignBrief, answer: &str, locale: &str) -> Result<Grade> {
    if answer.trim().len() < 40 {
        bail!("write your design first — there is nothing here to judge yet");
    }
    if brief.rubric.is_empty() {
        bail!("this brief has no rubric, so there is nothing to judge it against");
    }
    let settings = store::read_settings();
    let api_key = store::read_api_key();
    let messages = [
        Message::system(GRADER_SYSTEM),
        Message::user(grade_prompt(brief, answer, locale)),
    ];
    let (raw, _) = llm::chat_json::<Value>(
        &settings.llm,
        api_key.as_deref(),
        &messages,
        &ChatOptions {
            json: true,
            // Grading is a judgement that should not wander between runs.
            temperature: Some(0.2),
            max_tokens: Some(3_000),
            timeout_ms: Some(180_000),
        },
    )
    .await
    .map_err(|e| anyhow::anyhow!(root(&e)))?;
    normalize_grade(&raw, brief)
}

fn design_prompt(req: &DesignRequest, previous_error: Option<&str>) -> String {
    let rejected = previous_error
        .map(|e| {
            format!(
                "Your previous attempt was REJECTED:\n{}\n\nFix exactly that and return the whole brief again.\n\n",
                clip(e, 1_500)
            )
        })
        .unwrap_or_default();
    let flavour = if req.category == "architecture" {
        "This is an ARCHITECTURE brief: it is about an existing codebase or organisation — boundaries, a migration, a decision between two shapes, a test strategy. Not about scaling a green-field service."
    } else {
        "This is a SYSTEM DESIGN brief: a service to design, with real numbers for traffic, data and latency."
    };
    let difficulty = req.difficulty.unwrap_or(Difficulty::Medium).id();
    format!(
        "{rejected}Write a design practice brief about: {topic}

{flavour}
Difficulty: {difficulty}.

Return JSON:
{{
  \"title\": \"short, concrete\",
  \"scenario\": \"markdown — the situation, as a colleague would describe it. Who wants what, and what already exists.\",
  \"requirements\": [\"what it must do\"],
  \"constraints\": [\"the numbers and limits that make the choices real\"],
  \"rubric\": [{{ \"id\": \"kebab-case\", \"title\": \"the point\", \"detail\": \"what a complete answer says about it\" }}],
  \"reference\": \"markdown — notes on what a strong answer covers, point by point\",
  \"topics\": [\"two or three tags\"]
}}

The rules that are checked — a brief failing any of these is rejected whole:

1. Four to eight rubric points, each with an id, a title and a detail that says
   what a complete answer decides, not merely which topic it mentions.
2. At least three requirements and two constraints. Constraints carry numbers:
   traffic, data size, latency, team size, money. A brief with no numbers has no
   trade-offs in it.
3. \"reference\" covers every rubric point, with the reasoning — it is graded
   against your own rubric and has to score at least {floor} out of 100.
4. The rubric must reject a vague answer: naming tools (\"add a cache\", \"use a
   queue\", \"make it highly available\") must not be enough to pass a point.
5. Nothing in the rubric that the scenario and the constraints do not give the
   reader enough to answer.

Write the scenario in the second person, about work. No puzzle framing, no
\"imagine you are at a big tech company\".",
        topic = clip(req.topic.trim(), 400),
        floor = REFERENCE_FLOOR,
    )
}

/// Validate one authored brief, or say what is wrong with it.
pub fn normalize_design(raw: &Value, req: &DesignRequest, now_ms: i64) -> Result<DesignBrief> {
    let title = text(raw, &["title"]).trim().to_string();
    if title.is_empty() {
        bail!("the model returned no title");
    }
    let scenario = text(raw, &["scenario", "prompt", "situation"])
        .trim()
        .to_string();
    if scenario.len() < 120 {
        bail!("the scenario is too thin to design against — it needs the situation, who wants it, and what already exists");
    }

    let requirements = string_list(raw, "requirements");
    if requirements.len() < 3 {
        bail!(
            "a brief needs at least three requirements; it had {}",
            requirements.len()
        );
    }
    let constraints = string_list(raw, "constraints");
    if constraints.len() < 2 {
        bail!(
            "a brief needs at least two constraints with real numbers in them; it had {}",
            constraints.len()
        );
    }
    if !constraints
        .iter()
        .any(|c| c.chars().any(|ch| ch.is_ascii_digit()))
    {
        bail!("none of the constraints carries a number, so the brief has no trade-offs in it");
    }

    let rubric: Vec<RubricItem> = raw
        .get("rubric")
        .and_then(Value::as_array)
        .map(|items| {
            items
                .iter()
                .filter_map(|r| {
                    let title = text(r, &["title", "point", "name"]).trim().to_string();
                    let detail = text(r, &["detail", "description", "body"])
                        .trim()
                        .to_string();
                    if title.is_empty() || detail.is_empty() {
                        return None;
                    }
                    let id = text(r, &["id"]).trim().to_string();
                    Some(RubricItem {
                        id: catalog::slugify(if id.is_empty() { &title } else { &id }),
                        title,
                        detail,
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if !(4..=8).contains(&rubric.len()) {
        bail!(
            "a brief needs four to eight rubric points, each with an id, a title and a detail; it had {}",
            rubric.len()
        );
    }
    // Two points with the same id would collapse into one verdict and silently
    // change what the answer is scored out of.
    let mut ids: Vec<&str> = rubric.iter().map(|r| r.id.as_str()).collect();
    ids.sort_unstable();
    let before = ids.len();
    ids.dedup();
    if ids.len() != before {
        bail!("two rubric points share an id; each point needs its own");
    }

    let reference = text(raw, &["reference", "notes", "answer"])
        .trim()
        .to_string();
    if reference.len() < 400 {
        bail!("the reference notes are too short to cover the rubric — write what a strong answer decides at each point");
    }

    let known: Vec<String> = catalog::design_categories()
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
            .unwrap_or_else(|| "system-design".into())
    };

    Ok(DesignBrief {
        id: format!(
            "gen-{}-{}",
            catalog::slugify(&title),
            base36(now_ms.max(0) as u64)
        ),
        title,
        category,
        difficulty: req.difficulty.unwrap_or(Difficulty::Medium),
        scenario,
        requirements,
        constraints,
        rubric,
        reference,
        topics: string_list(raw, "topics").into_iter().take(4).collect(),
        order: None,
        source: "generated".to_string(),
    })
}

/// Grade the brief's own notes, then a vague answer, and say what is wrong when
/// the two scores do not straddle the rubric.
///
/// This is the design half of the two-sided check the problem generator does
/// with tests: there the tests must pass the solution and fail the starter,
/// here the rubric must pass the reference and fail hand-waving. It is the only
/// way to find out whether a generated rubric judges anything at all.
async fn verify_brief(brief: &DesignBrief) -> Result<(u8, u8)> {
    let reference = grade(brief, &brief.reference, "en").await?;
    if reference.score < REFERENCE_FLOOR {
        let missed = reference
            .items
            .iter()
            .filter(|i| i.verdict != Coverage::Covered)
            .map(|i| i.title.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        bail!(
            "your own reference notes score {} out of 100 against your own rubric (needs {}). These points are not covered by the notes: {}. Either the notes must answer them or the rubric must not ask for them.",
            reference.score,
            REFERENCE_FLOOR,
            missed
        );
    }

    let shallow = grade(brief, SHALLOW_ANSWER, "en").await?;
    if shallow.score > SHALLOW_CEILING {
        bail!(
            "a deliberately vague answer — \"load balancer, database, cache, scale horizontally\" — scores {} out of 100 against your rubric (must stay at or under {}). The rubric's details are too easy to satisfy: say what a complete answer decides at each point.",
            shallow.score,
            SHALLOW_CEILING
        );
    }
    Ok((reference.score, shallow.score))
}

/// Write a brief with the model, check that its rubric discriminates, and save
/// it only once it does.
pub async fn generate_design<F>(
    req: &DesignRequest,
    now_ms: i64,
    mut progress: F,
) -> Result<DesignBrief>
where
    F: FnMut(GenerateProgress),
{
    if req.topic.trim().is_empty() {
        bail!("name a system or a situation for the brief to be about");
    }
    let settings = store::read_settings();
    let api_key = store::read_api_key();
    let mut last_error: Option<String> = None;

    for attempt in 1..=MAX_DESIGN_ATTEMPTS {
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
            Message::system(AUTHOR_SYSTEM),
            Message::user(design_prompt(req, last_error.as_deref())),
        ];
        let reply = llm::chat_json::<Value>(
            &settings.llm,
            api_key.as_deref(),
            &messages,
            &ChatOptions {
                json: true,
                temperature: Some(0.8),
                // A scenario, a rubric and reference notes is a lot of prose.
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

        let brief = match normalize_design(&raw, req, now_ms) {
            Ok(brief) => brief,
            Err(e) => {
                last_error = Some(e.to_string());
                continue;
            }
        };

        progress(GenerateProgress {
            index: 1,
            total: 1,
            attempt,
            stage: "verifying".to_string(),
            detail: "grading the brief against its own rubric".to_string(),
        });

        match verify_brief(&brief).await {
            Ok((reference, shallow)) => {
                store::save_design(&brief)?;
                progress(GenerateProgress {
                    index: 1,
                    total: 1,
                    attempt,
                    stage: "saved".to_string(),
                    detail: format!(
                        "{} — its notes score {reference}, hand-waving scores {shallow}",
                        brief.title
                    ),
                });
                return Ok(brief);
            }
            Err(e) => last_error = Some(root(&e)),
        }
    }

    let detail =
        last_error.unwrap_or_else(|| "the model never returned a usable brief".to_string());
    progress(GenerateProgress {
        index: 1,
        total: 1,
        attempt: MAX_DESIGN_ATTEMPTS,
        stage: "rejected".to_string(),
        detail: detail.clone(),
    });
    bail!(detail)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn brief() -> DesignBrief {
        DesignBrief {
            id: "b".into(),
            title: "A queue".into(),
            category: "system-design".into(),
            difficulty: Difficulty::Medium,
            scenario: "You need a queue.".into(),
            requirements: vec!["deliver once".into()],
            constraints: vec!["1000 a second".into()],
            rubric: vec![
                RubricItem {
                    id: "api".into(),
                    title: "The API".into(),
                    detail: "…".into(),
                },
                RubricItem {
                    id: "storage".into(),
                    title: "Storage".into(),
                    detail: "…".into(),
                },
                RubricItem {
                    id: "failure".into(),
                    title: "Failure".into(),
                    detail: "…".into(),
                },
            ],
            reference: "…".into(),
            topics: vec![],
            order: None,
            source: "builtin".into(),
        }
    }

    #[test]
    fn the_score_comes_from_the_verdicts_not_from_the_model() {
        let raw = json!({
            // A model that grades itself generously: every point missing, and
            // a flattering number on top.
            "score": 95,
            "overall": 95,
            "items": [
                { "id": "api", "verdict": "missing", "comment": "not addressed" },
                { "id": "storage", "verdict": "missing", "comment": "not addressed" },
                { "id": "failure", "verdict": "missing", "comment": "not addressed" }
            ]
        });
        let grade = normalize_grade(&raw, &brief()).unwrap();
        assert_eq!(grade.score, 0);
    }

    #[test]
    fn a_partial_point_is_worth_half_of_a_covered_one() {
        let raw = json!({
            "items": [
                { "id": "api", "verdict": "covered", "comment": "" },
                { "id": "storage", "verdict": "partial", "comment": "" },
                { "id": "failure", "verdict": "missing", "comment": "" }
            ]
        });
        let grade = normalize_grade(&raw, &brief()).unwrap();
        // 3 halves out of 6.
        assert_eq!(grade.score, 50);
        assert_eq!(grade.count(Coverage::Covered), 1);
        assert_eq!(grade.count(Coverage::Partial), 1);
        assert_eq!(grade.count(Coverage::Missing), 1);
    }

    #[test]
    fn a_point_the_grader_skipped_counts_as_missing() {
        let raw = json!({
            "items": [{ "id": "api", "verdict": "covered", "comment": "clear" }]
        });
        let grade = normalize_grade(&raw, &brief()).unwrap();
        assert_eq!(grade.items.len(), 3, "one verdict per rubric point, always");
        assert_eq!(grade.items[2].verdict, Coverage::Missing);
        assert_eq!(grade.score, 33);
    }

    #[test]
    fn a_point_the_grader_invented_is_dropped() {
        let raw = json!({
            "items": [
                { "id": "api", "verdict": "covered", "comment": "" },
                { "id": "storage", "verdict": "covered", "comment": "" },
                { "id": "failure", "verdict": "covered", "comment": "" },
                { "id": "monitoring", "verdict": "missing", "comment": "no dashboards" }
            ]
        });
        let grade = normalize_grade(&raw, &brief()).unwrap();
        assert_eq!(grade.items.len(), 3);
        assert_eq!(grade.score, 100, "an invented point cannot lower the score");
    }

    #[test]
    fn verdicts_match_by_title_when_the_ids_are_missing() {
        let raw = json!({
            "items": [
                { "title": "The API", "verdict": "covered", "comment": "" },
                { "title": "Storage", "verdict": "covered", "comment": "" },
                { "title": "Failure", "verdict": "partial", "comment": "" }
            ]
        });
        let grade = normalize_grade(&raw, &brief()).unwrap();
        assert_eq!(grade.score, 83);
    }

    #[test]
    fn a_reply_with_no_verdicts_is_not_a_grade() {
        let err = normalize_grade(&json!({ "summary": "looks good" }), &brief()).unwrap_err();
        assert!(err.to_string().contains("no verdicts"));
    }

    fn request() -> DesignRequest {
        DesignRequest {
            topic: "a notification service".into(),
            category: "system-design".into(),
            difficulty: Some(Difficulty::Medium),
        }
    }

    fn authored(rubric: Value, constraints: Value, reference: &str) -> Value {
        json!({
            "title": "Notifications",
            "scenario": "Your product needs to send notifications by email, push and SMS, and the team that owns it is two people. Today every service sends its own email and nobody can tell what was sent to whom.",
            "requirements": ["send by three channels", "retry a failure", "never send twice"],
            "constraints": constraints,
            "rubric": rubric,
            "reference": reference,
            "topics": ["queues"]
        })
    }

    fn points(n: usize) -> Value {
        Value::Array(
            (0..n)
                .map(|i| {
                    json!({
                        "id": format!("point-{i}"),
                        "title": format!("Point {i}"),
                        "detail": "what a complete answer decides here"
                    })
                })
                .collect(),
        )
    }

    #[test]
    fn a_brief_needs_four_to_eight_rubric_points() {
        let numbers = json!(["200,000 notifications a day", "two engineers"]);
        let long = "x".repeat(500);
        let err = normalize_design(&authored(points(3), numbers.clone(), &long), &request(), 0)
            .unwrap_err();
        assert!(err.to_string().contains("four to eight"), "{err}");
        let err = normalize_design(&authored(points(9), numbers.clone(), &long), &request(), 0)
            .unwrap_err();
        assert!(err.to_string().contains("four to eight"), "{err}");
        assert!(normalize_design(&authored(points(5), numbers, &long), &request(), 0).is_ok());
    }

    #[test]
    fn constraints_without_a_number_are_not_constraints() {
        let vague = json!(["it should be fast", "it should be reliable"]);
        let err = normalize_design(&authored(points(5), vague, &"x".repeat(500)), &request(), 0)
            .unwrap_err();
        assert!(err.to_string().contains("number"), "{err}");
    }

    #[test]
    fn two_rubric_points_may_not_share_an_id() {
        let clashing = json!([
            { "id": "read-path", "title": "Read path", "detail": "…" },
            { "id": "read-path", "title": "Reads, again", "detail": "…" },
            { "id": "writes", "title": "Write path", "detail": "…" },
            { "id": "failure", "title": "Failure", "detail": "…" }
        ]);
        let err = normalize_design(
            &authored(
                clashing,
                json!(["1,000 a second", "2 engineers"]),
                &"x".repeat(500),
            ),
            &request(),
            0,
        )
        .unwrap_err();
        assert!(err.to_string().contains("share an id"), "{err}");
    }

    #[test]
    fn a_brief_without_notes_long_enough_to_cover_its_rubric_is_rejected() {
        let err = normalize_design(
            &authored(
                points(5),
                json!(["1,000 a second", "2 engineers"]),
                "Use a queue.",
            ),
            &request(),
            0,
        )
        .unwrap_err();
        assert!(err.to_string().contains("reference notes"), "{err}");
    }

    #[test]
    fn a_generated_brief_is_its_own_source_and_keeps_the_asked_for_category() {
        let brief = normalize_design(
            &authored(
                points(5),
                json!(["1,000 a second", "2 engineers"]),
                &"x".repeat(500),
            ),
            &DesignRequest {
                topic: "splitting a database".into(),
                category: "architecture".into(),
                difficulty: Some(Difficulty::Hard),
            },
            1_700_000_000_000,
        )
        .unwrap();
        assert_eq!(brief.category, "architecture");
        assert_eq!(brief.difficulty, Difficulty::Hard);
        assert_eq!(brief.source, "generated");
        assert!(brief.id.starts_with("gen-notifications-"));
    }

    #[test]
    fn an_answer_too_short_to_judge_never_reaches_the_model() {
        // No server is configured in a test run; reaching the model would be an
        // error about the endpoint, not about the answer.
        let err = tokio::runtime::Runtime::new()
            .unwrap()
            .block_on(grade(&brief(), "use a queue", "en"))
            .unwrap_err();
        assert!(err.to_string().contains("write your design first"), "{err}");
    }

    #[test]
    fn the_bundled_briefs_are_answerable() {
        let known: Vec<String> = catalog::design_categories()
            .into_iter()
            .map(|c| c.id)
            .collect();
        let briefs = catalog::bundled_designs();
        assert!(briefs.len() >= 10, "the bundled set is {}", briefs.len());
        for b in briefs {
            assert!(known.contains(&b.category), "{}: unknown category", b.id);
            assert!(
                (4..=8).contains(&b.rubric.len()),
                "{}: {} rubric points",
                b.id,
                b.rubric.len()
            );
            let mut ids: Vec<&str> = b.rubric.iter().map(|r| r.id.as_str()).collect();
            ids.sort_unstable();
            let before = ids.len();
            ids.dedup();
            assert_eq!(ids.len(), before, "{}: a rubric id is repeated", b.id);
            assert!(b.requirements.len() >= 3, "{}: too few requirements", b.id);
            assert!(b.constraints.len() >= 2, "{}: too few constraints", b.id);
            assert!(
                b.constraints
                    .iter()
                    .any(|c| c.chars().any(|ch| ch.is_ascii_digit())),
                "{}: no constraint carries a number",
                b.id
            );
            assert!(
                b.reference.len() > 800,
                "{}: the notes are {} characters",
                b.id,
                b.reference.len()
            );
            assert!(b.scenario.len() > 120, "{}: thin scenario", b.id);
            for item in &b.rubric {
                assert!(
                    !item.detail.trim().is_empty(),
                    "{}: a point has no detail",
                    b.id
                );
            }
        }
    }

    #[test]
    fn the_task_the_ui_receives_never_carries_the_notes() {
        let brief = catalog::bundled_designs().remove(0);
        let notes = brief.reference.clone();
        let raw = serde_json::to_string(&DesignTask::from(brief)).unwrap();
        assert!(!raw.contains("reference"));
        assert!(!raw.contains(notes.trim()));
    }
}
