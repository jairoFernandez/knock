//! Asking the model about the exercise in front of you.
//!
//! Two very different requests share a module because they share their
//! context: the coach answers questions about the problem you are on, and
//! assisted mode offers the next line while you write it. Both are given the
//! statement, the reference solution and what you have actually typed, which is
//! what makes "what is wrong with my approach?" answerable concretely instead
//! of generically.

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};

use super::catalog;
use super::llm::{self, ChatOptions, Message};
use super::store;
use super::types::Language;

/// Turns of history to send. Enough for a follow-up, small enough for a model
/// running on the user's own machine.
pub const HISTORY_TURNS: usize = 6;

/// What the UI says about the session, so the answer can be about it.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoachContext {
    #[serde(default)]
    pub problem_id: Option<String>,
    #[serde(default)]
    pub language: Option<Language>,
    /// What the user has written so far.
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub locale: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
    /// user | assistant
    pub role: String,
    pub content: String,
}

const NO_EXERCISE: &str = "You are a concise algorithms and data-structures tutor. No exercise is
open, so answer the question on its own terms.

Answer in markdown, at most 120 words. Prefer 2-4 short sentences over a list;
use at most 3 bullets and only when the answer is genuinely a set of cases.
Never pad with restatements or generic advice.";

/// The model gets the problem, the reference solution and the user's own code.
///
/// The solution is in the prompt on purpose, with an instruction not to paste
/// it: a tutor that cannot see the answer gives vaguer hints than one that can,
/// and the user can always reveal it themselves.
pub fn system_prompt(ctx: &CoachContext) -> String {
    let Some(problem_id) = ctx.problem_id.as_deref().filter(|id| !id.trim().is_empty()) else {
        return NO_EXERCISE.to_string();
    };
    let language = ctx.language.unwrap_or(Language::Typescript);
    let locale = ctx.locale.as_deref().unwrap_or("en");
    let Ok(exercise) = catalog::exercise_for(problem_id, language, locale) else {
        return NO_EXERCISE.to_string();
    };
    let code = ctx
        .code
        .as_deref()
        .map(str::trim)
        .filter(|c| !c.is_empty())
        .map(|c| clip(c, 3_000))
        .unwrap_or_else(|| "(nothing yet)".to_string());
    let id = language.id();

    format!(
        "You are a patient algorithms tutor helping someone solve \"{title}\".

PROBLEM
{prompt}

REFERENCE SOLUTION ({id}) — do NOT paste it verbatim unless the developer
explicitly asks to see the full solution. Guide them to it instead.
```{id}
{solution}
```

WHAT THEY HAVE WRITTEN SO FAR
```{id}
{code}
```

Answer in markdown, at most 120 words unless asked for detail. Prefer short
sentences over lists; use at most 3 bullets. When they are stuck, give the next
hint, not the whole answer. When they ask about complexity, be precise about
both time and space.{language_note}",
        title = exercise.title,
        prompt = exercise.prompt,
        solution = exercise.solution,
        language_note = if locale.starts_with("en") {
            String::new()
        } else {
            format!("\n\nAnswer in the same language as the question (locale \"{locale}\").")
        }
    )
}

/// Ask the coach, streaming the reply through `on_token`.
///
/// Streaming is not a nicety: a local model takes tens of seconds, and a coach
/// that shows nothing until it is done looks broken.
pub async fn ask<F>(history: &[Turn], ctx: &CoachContext, on_token: F) -> Result<String>
where
    F: FnMut(&str),
{
    let question = history
        .iter()
        .rev()
        .find(|t| t.role == "user")
        .map(|t| t.content.trim())
        .unwrap_or_default();
    if question.is_empty() {
        bail!("ask a question first");
    }

    let settings = store::read_settings();
    let api_key = store::read_api_key();
    let mut messages = vec![Message::system(system_prompt(ctx))];
    for turn in tail(history, HISTORY_TURNS) {
        messages.push(Message {
            role: if turn.role == "assistant" {
                "assistant".to_string()
            } else {
                "user".to_string()
            },
            content: turn.content.clone(),
        });
    }

    llm::chat_stream(
        &settings.llm,
        api_key.as_deref(),
        &messages,
        &ChatOptions {
            json: false,
            temperature: Some(0.4),
            // Small models ignore "be concise", so a ceiling is still wanted —
            // but a reasoning model spends this budget thinking before writing
            // a word, and too low a cap returns an empty reply.
            max_tokens: Some(2_000),
            timeout_ms: Some(120_000),
        },
        on_token,
    )
    .await
}

/// The continuation assisted mode offers, or nothing.
///
/// Deliberately weak: one short line, only after a pause, and it costs a hint
/// when accepted. In the other modes the point is to write it yourself.
pub async fn suggest(ctx: &CoachContext, before: &str) -> Result<Option<String>> {
    let prefix = before.lines().last().unwrap_or("").trim();
    // Nothing to continue from on a blank line.
    if prefix.chars().count() < 3 {
        return Ok(None);
    }
    let settings = store::read_settings();
    let api_key = store::read_api_key();
    let language = ctx.language.unwrap_or(Language::Typescript);
    let (title, prompt) = ctx
        .problem_id
        .as_deref()
        .and_then(|id| {
            catalog::exercise_for(id, language, ctx.locale.as_deref().unwrap_or("en")).ok()
        })
        .map(|e| (e.title, e.prompt))
        .unwrap_or_default();

    let messages = [
        Message::system("You are a code completion engine. You emit only code, never prose."),
        Message::user(format!(
            "Continue this {id} code with the NEXT LINE ONLY.
Problem being solved: {title} — {prompt}

```
{window}
```

Output only the raw continuation text for the current cursor position. No
explanation, no markdown fences, no repetition of what is already written.",
            id = language.id(),
            window = tail_chars(before, 2_000)
        )),
    ];

    let raw = llm::chat(
        &settings.llm,
        api_key.as_deref(),
        &messages,
        &ChatOptions {
            json: false,
            temperature: Some(0.2),
            // Headroom for a reasoning model's hidden thinking; the reply
            // itself is trimmed to one line regardless.
            max_tokens: Some(600),
            timeout_ms: Some(12_000),
        },
    )
    .await?;

    Ok(clean_suggestion(&raw))
}

/// Small local models still emit fences, echo the prompt and run long. Trim to
/// a single line of usable continuation, or nothing.
pub fn clean_suggestion(raw: &str) -> Option<String> {
    let without_fences: String = raw
        .lines()
        .filter(|line| !line.trim_start().starts_with("```"))
        .collect::<Vec<_>>()
        .join("\n");
    // Only ever offer the first line: multi-line ghost text is too disruptive.
    let line = without_fences
        .lines()
        .find(|l| !l.trim().is_empty())?
        .trim_end();
    if line.trim().is_empty() {
        return None;
    }
    Some(if line.chars().count() > 120 {
        line.chars().take(120).collect()
    } else {
        line.to_string()
    })
}

fn tail(turns: &[Turn], n: usize) -> &[Turn] {
    if turns.len() > n {
        &turns[turns.len() - n..]
    } else {
        turns
    }
}

fn clip(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

/// The last `max` characters, which is the part a completion continues from.
fn tail_chars(s: &str, max: usize) -> String {
    let count = s.chars().count();
    if count <= max {
        return s.to_string();
    }
    s.chars().skip(count - max).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn with_no_exercise_the_coach_answers_on_its_own_terms() {
        let prompt = system_prompt(&CoachContext::default());
        assert!(prompt.contains("No exercise is"));
        // Nothing about a solution can leak when there is none.
        assert!(!prompt.contains("REFERENCE SOLUTION"));
    }

    #[test]
    fn an_open_exercise_puts_the_statement_and_the_users_code_in_the_prompt() {
        let prompt = system_prompt(&CoachContext {
            problem_id: Some("two-sum".into()),
            language: Some(Language::Typescript),
            code: Some("function twoSum() {}".into()),
            locale: None,
        });
        assert!(prompt.contains("Two Sum"), "{prompt}");
        assert!(prompt.contains("REFERENCE SOLUTION"));
        assert!(prompt.contains("do NOT paste it verbatim"));
        assert!(prompt.contains("function twoSum() {}"));
    }

    #[test]
    fn an_empty_editor_says_so_rather_than_sending_nothing() {
        let prompt = system_prompt(&CoachContext {
            problem_id: Some("two-sum".into()),
            language: Some(Language::Typescript),
            code: Some("   ".into()),
            locale: None,
        });
        assert!(prompt.contains("(nothing yet)"));
    }

    #[test]
    fn a_problem_that_does_not_exist_degrades_instead_of_failing() {
        let prompt = system_prompt(&CoachContext {
            problem_id: Some("no-such-problem".into()),
            ..CoachContext::default()
        });
        assert!(prompt.contains("No exercise is"));
    }

    #[test]
    fn a_non_english_session_asks_for_an_answer_in_that_language() {
        let prompt = system_prompt(&CoachContext {
            problem_id: Some("two-sum".into()),
            language: Some(Language::Typescript),
            code: None,
            locale: Some("es".into()),
        });
        assert!(prompt.contains("locale \"es\""), "{prompt}");
    }

    #[test]
    fn a_suggestion_is_one_line_without_fences() {
        assert_eq!(
            clean_suggestion("```ts\n  return map.get(x);\nconsole.log(1);\n```").as_deref(),
            Some("  return map.get(x);")
        );
        assert_eq!(clean_suggestion("\n\n").as_deref(), None);
        assert_eq!(clean_suggestion("").as_deref(), None);
        let long = "x".repeat(200);
        assert_eq!(clean_suggestion(&long).unwrap().chars().count(), 120);
    }

    #[test]
    fn only_the_last_turns_are_sent() {
        let turns: Vec<Turn> = (0..10)
            .map(|i| Turn {
                role: "user".into(),
                content: format!("q{i}"),
            })
            .collect();
        let sent = tail(&turns, HISTORY_TURNS);
        assert_eq!(sent.len(), HISTORY_TURNS);
        assert_eq!(sent[0].content, "q4");
    }
}
