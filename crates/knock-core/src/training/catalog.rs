//! The problem and lesson catalogue: what ships in the binary, plus whatever
//! the user has added under the store directory.

use anyhow::{anyhow, Context, Result};
use std::path::Path;

use super::store;
use super::types::{
    CategoryInfo, DesignBrief, Difficulty, Exercise, Language, Lesson, PatternInfo, Problem,
};

const BUNDLED_PROBLEMS: &str = include_str!("../../assets/training/problems.json");
const BUNDLED_PATTERNS: &str = include_str!("../../assets/training/patterns.json");
const BUNDLED_LESSONS: &str = include_str!("../../assets/training/lessons.json");
const BUNDLED_CATEGORIES: &str = include_str!("../../assets/training/lesson-categories.json");
const BUNDLED_DESIGNS: &str = include_str!("../../assets/training/designs.json");
const BUNDLED_DESIGN_CATEGORIES: &str =
    include_str!("../../assets/training/design-categories.json");

/// The interview patterns, in the order they are usually studied: each one
/// assumes the ones above it. That ordering is what makes the catalogue a study
/// plan rather than an alphabetical list.
pub fn patterns() -> Vec<PatternInfo> {
    serde_json::from_str(BUNDLED_PATTERNS).expect("bundled patterns.json is valid")
}

/// Study order of a pattern. Unknown patterns sort last, so a problem with a
/// pattern this build does not know still appears.
pub fn pattern_order(id: Option<&str>) -> usize {
    let all = patterns();
    match id {
        Some(id) => all
            .iter()
            .position(|p| p.id == id)
            .unwrap_or(usize::MAX - 1),
        None => usize::MAX - 1,
    }
}

pub fn lesson_categories() -> Vec<CategoryInfo> {
    serde_json::from_str(BUNDLED_CATEGORIES).expect("bundled lesson-categories.json is valid")
}

pub fn bundled_problems() -> Vec<Problem> {
    serde_json::from_str(BUNDLED_PROBLEMS).expect("bundled problems.json is valid")
}

pub fn bundled_lessons() -> Vec<Lesson> {
    serde_json::from_str(BUNDLED_LESSONS).expect("bundled lessons.json is valid")
}

/// The two halves of design practice. Separate from the lesson categories:
/// a brief is not a lesson and does not belong in the same list.
pub fn design_categories() -> Vec<CategoryInfo> {
    serde_json::from_str(BUNDLED_DESIGN_CATEGORIES)
        .expect("bundled design-categories.json is valid")
}

pub fn bundled_designs() -> Vec<DesignBrief> {
    serde_json::from_str(BUNDLED_DESIGNS).expect("bundled designs.json is valid")
}

/// Every brief: bundled first, then the user's own, in study order. A user
/// brief reusing a bundled id replaces it.
pub fn all_designs() -> Vec<DesignBrief> {
    all_designs_in(&store::designs_dir())
}

pub fn all_designs_in(dir: &Path) -> Vec<DesignBrief> {
    let mut out = bundled_designs();
    for added in store::read_designs(dir) {
        match out.iter().position(|b| b.id == added.id) {
            Some(i) => out[i] = added,
            None => out.push(added),
        }
    }
    let order: Vec<String> = design_categories().into_iter().map(|c| c.id).collect();
    let rank = |category: &str| {
        order
            .iter()
            .position(|c| c == category)
            .unwrap_or(order.len())
    };
    out.sort_by(|a, b| {
        rank(&a.category)
            .cmp(&rank(&b.category))
            .then(a.difficulty.order().cmp(&b.difficulty.order()))
            .then(a.order.unwrap_or(0).cmp(&b.order.unwrap_or(0)))
            .then(a.title.cmp(&b.title))
    });
    out
}

pub fn find_design(id: &str) -> Option<DesignBrief> {
    all_designs().into_iter().find(|b| b.id == id)
}

/// Every problem: the bundled catalogue, then the user's own, sorted into
/// study order. A user problem reusing a bundled id replaces it, which is how
/// a locally edited copy of a bundled problem wins.
pub fn all_problems() -> Vec<Problem> {
    all_problems_in(&store::problems_dir())
}

pub fn all_problems_in(dir: &Path) -> Vec<Problem> {
    let mut out = bundled_problems();
    for added in store::read_problems(dir) {
        match out.iter().position(|p| p.id == added.id) {
            Some(i) => out[i] = added,
            None => out.push(added),
        }
    }
    sort_problems(&mut out);
    out
}

/// Pattern first, then difficulty tier, then the author's ordering.
pub fn sort_problems(problems: &mut [Problem]) {
    problems.sort_by(|a, b| {
        pattern_order(a.pattern.as_deref())
            .cmp(&pattern_order(b.pattern.as_deref()))
            .then(a.difficulty.order().cmp(&b.difficulty.order()))
            .then(a.order.unwrap_or(0).cmp(&b.order.unwrap_or(0)))
            .then(a.title.cmp(&b.title))
    });
}

pub fn find_problem(id: &str) -> Option<Problem> {
    all_problems().into_iter().find(|p| p.id == id)
}

pub fn all_lessons() -> Vec<Lesson> {
    all_lessons_in(&store::lessons_dir())
}

/// The bundled lessons plus the user's own, in syllabus order. A user lesson
/// reusing a bundled id replaces it, the same way a user problem does.
pub fn all_lessons_in(dir: &Path) -> Vec<Lesson> {
    let mut out = bundled_lessons();
    for added in store::read_lessons(dir) {
        match out.iter().position(|l| l.id == added.id) {
            Some(i) => out[i] = added,
            None => out.push(added),
        }
    }
    let order: Vec<String> = lesson_categories().into_iter().map(|c| c.id).collect();
    let rank = |category: &str| {
        order
            .iter()
            .position(|c| c == category)
            .unwrap_or(order.len())
    };
    out.sort_by(|a, b| {
        rank(&a.category)
            .cmp(&rank(&b.category))
            .then(a.order.unwrap_or(0).cmp(&b.order.unwrap_or(0)))
            .then(a.title.cmp(&b.title))
    });
    out
}

pub fn find_lesson(id: &str) -> Option<Lesson> {
    all_lessons().into_iter().find(|l| l.id == id)
}

/// The lesson that explains a problem's pattern, when there is one.
pub fn lesson_for_problem(problem_id: &str) -> Option<Lesson> {
    let problem = find_problem(problem_id)?;
    let lessons = all_lessons();
    lessons
        .iter()
        .find(|l| l.practice.iter().any(|p| p == problem_id))
        .or_else(|| {
            problem.pattern.as_deref().and_then(|pattern| {
                lessons
                    .iter()
                    .find(|l| l.pattern.as_deref() == Some(pattern))
            })
        })
        .cloned()
}

/// Turn a title or id into something safe as a file name and as an import.
pub fn slugify(s: &str) -> String {
    let mut out = String::new();
    let mut pending_dash = false;
    for ch in s.to_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            if pending_dash && !out.is_empty() {
                out.push('-');
            }
            pending_dash = false;
            out.push(ch);
        } else {
            pending_dash = true;
        }
        if out.chars().count() >= 48 {
            break;
        }
    }
    if out.is_empty() {
        "exercise".to_string()
    } else {
        out
    }
}

/// The basename the exercise's files use. Derived from the id, not the title:
/// the test file's import is written against the id, so deriving from the title
/// would break the import the moment the two differ. Python cannot have a
/// hyphen in a module name.
pub fn file_slug(exercise_id: &str, language: Language) -> String {
    let base = slugify(exercise_id);
    if language == Language::Python {
        base.replace('-', "_")
    } else {
        base
    }
}

/// The catalogue id behind an exercise id, dropping the language suffix.
pub fn problem_id_of(exercise_id: &str) -> String {
    for suffix in ["-ts", "-js", "-py"] {
        if let Some(stripped) = exercise_id.strip_suffix(suffix) {
            return stripped.to_string();
        }
    }
    exercise_id.to_string()
}

/// Flatten a problem into the per-language exercise a session works on.
///
/// `locale` picks the prose; code is never translated. The tests are authored
/// against the literal `SLUG`, bound here to the file name the exercise will
/// use, so the same source works whatever it ends up being called.
pub fn to_exercise(problem: &Problem, language: Language, locale: &str) -> Result<Exercise> {
    let impl_ = problem.implementations.get(language.id()).ok_or_else(|| {
        anyhow!(
            "\"{}\" has no {} implementation",
            problem.title,
            language.id()
        )
    })?;

    let id = format!("{}-{}", problem.id, language.suffix());
    let slug = file_slug(&id, language);
    let (title, prompt, hint) = problem.localised(locale);
    let translated = problem
        .translations
        .as_ref()
        .and_then(|t| t.get(locale))
        .map(|t| !t.title.trim().is_empty() && !t.prompt.trim().is_empty())
        .unwrap_or(false);

    Ok(Exercise {
        id,
        problem_id: problem.id.clone(),
        title,
        prompt,
        language,
        difficulty: problem.difficulty,
        topics: problem.topics.clone(),
        pattern: problem.pattern.clone(),
        hint,
        starter: impl_.starter.clone(),
        solution: impl_.solution.clone(),
        tests: impl_.tests.replace("SLUG", &slug),
        slug,
        source: problem.source.clone(),
        locale: locale.to_string(),
        translated,
    })
}

/// Build the exercise for `problem_id` in `language`.
pub fn exercise_for(problem_id: &str, language: Language, locale: &str) -> Result<Exercise> {
    let problem =
        find_problem(problem_id).with_context(|| format!("no problem with id \"{problem_id}\""))?;
    to_exercise(&problem, language, locale)
}

/// Every topic in the catalogue, most used first.
pub fn all_topics() -> Vec<(String, usize)> {
    let mut counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    for p in all_problems() {
        for t in p.topics {
            *counts.entry(t).or_insert(0) += 1;
        }
    }
    let mut out: Vec<(String, usize)> = counts.into_iter().collect();
    out.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    out
}

/// Difficulty tiers, easiest first.
pub fn difficulties() -> [Difficulty; 3] {
    [Difficulty::Easy, Difficulty::Medium, Difficulty::Hard]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn bundled_content_parses() {
        let problems = bundled_problems();
        assert!(problems.len() >= 13, "got {}", problems.len());
        assert!(!patterns().is_empty());
        assert!(bundled_lessons().len() >= 80);
        assert!(!lesson_categories().is_empty());
    }

    #[test]
    fn every_problem_has_a_language_and_a_known_pattern() {
        let known: Vec<String> = patterns().into_iter().map(|p| p.id).collect();
        for p in bundled_problems() {
            assert!(!p.languages().is_empty(), "{} has no language", p.id);
            if let Some(pattern) = &p.pattern {
                assert!(known.contains(pattern), "{} has pattern {pattern}", p.id);
            }
        }
    }

    #[test]
    fn tests_bind_the_slug_to_the_file_name() {
        let problem = find_problem("two-sum").expect("two-sum is bundled");
        let ex = to_exercise(&problem, Language::Typescript, "en").unwrap();
        assert_eq!(ex.id, "two-sum-ts");
        // The slug is the exercise id, not the problem id: the TypeScript and
        // Python copies of a problem are two files in one directory.
        assert_eq!(ex.slug, "two-sum-ts");
        assert!(!ex.tests.contains("SLUG"));
        assert!(ex.tests.contains("./two-sum-ts"));

        let py = to_exercise(&problem, Language::Python, "en").unwrap();
        assert_eq!(
            py.slug, "two_sum_py",
            "a python module cannot have a hyphen"
        );
        assert!(py.tests.contains("from two_sum_py import"));
    }

    #[test]
    fn an_unimplemented_language_is_an_error_not_a_broken_exercise() {
        let problem = find_problem("two-sum").unwrap();
        assert!(to_exercise(&problem, Language::Javascript, "en").is_err());
    }

    #[test]
    fn slugs_are_safe_and_bounded() {
        assert_eq!(slugify("Two Sum"), "two-sum");
        assert_eq!(slugify("  ¡Valid! Parentheses  "), "valid-parentheses");
        assert_eq!(slugify("***"), "exercise");
        assert!(slugify(&"a b".repeat(100)).chars().count() <= 48);
    }

    #[test]
    fn exercise_ids_map_back_to_their_problem() {
        assert_eq!(problem_id_of("two-sum-ts"), "two-sum");
        assert_eq!(problem_id_of("two-sum-py"), "two-sum");
        assert_eq!(problem_id_of("two-sum"), "two-sum");
        // Only the suffix goes: a problem genuinely called `…-ts-py` keeps it.
        assert_eq!(problem_id_of("learn-ts-py"), "learn-ts");
    }

    #[test]
    fn problems_sort_into_study_order() {
        let problems = all_problems_in(Path::new("/nonexistent"));
        let ranks: Vec<usize> = problems
            .iter()
            .map(|p| pattern_order(p.pattern.as_deref()))
            .collect();
        assert!(ranks.windows(2).all(|w| w[0] <= w[1]), "{ranks:?}");
    }

    #[test]
    fn a_lesson_is_found_for_a_problems_pattern() {
        // Not every pattern has a lesson; the ones that do must resolve.
        let found = all_problems()
            .iter()
            .filter_map(|p| lesson_for_problem(&p.id))
            .count();
        assert!(found > 0);
    }
}
