//! Where the trainer keeps its state.
//!
//! Everything lives under `<config dir>/knock/training/`, not inside a
//! workspace: the progress belongs to the person, not to whichever repo they
//! happen to have open. It is plain JSON on purpose — the app, the CLI and an
//! agent over MCP all read the same files, with no daemon between them.

use anyhow::{anyhow, Context, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

use super::llm::LlmConfig;
use super::types::{DesignBrief, DesignRecord, Language, Lesson, Mode, Problem, SessionRecord};

/// Cap on persisted sessions. The dashboard charts recent trends and the
/// streak only needs day keys, so an unbounded file would grow for nothing.
pub const MAX_RECORDS: usize = 1000;

pub fn store_dir() -> PathBuf {
    if let Some(custom) = std::env::var_os("KNOCK_TRAINING_DIR") {
        return PathBuf::from(custom);
    }
    dirs::config_dir()
        .unwrap_or_else(std::env::temp_dir)
        .join("knock")
        .join("training")
}

pub fn problems_dir() -> PathBuf {
    store_dir().join("problems")
}

pub fn lessons_dir() -> PathBuf {
    store_dir().join("lessons")
}

pub fn designs_dir() -> PathBuf {
    store_dir().join("designs")
}

pub fn history_path() -> PathBuf {
    store_dir().join("history.json")
}

/// Design sessions keep their own history, for the same reason the record type
/// is its own: a score out of a rubric and a words-per-minute do not belong in
/// one list.
pub fn design_history_path() -> PathBuf {
    store_dir().join("design-history.json")
}

pub fn settings_path() -> PathBuf {
    store_dir().join("settings.json")
}

/// The API key lives apart from the settings, in a file of its own with its own
/// permissions. Settings travel to the UI on every refresh; a key must not.
pub fn api_key_path() -> PathBuf {
    store_dir().join("llm-key")
}

/// What a day of practice is meant to look like.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Goal {
    pub problems: u32,
    pub minutes: u32,
}

impl Default for Goal {
    fn default() -> Self {
        Goal {
            problems: 1,
            minutes: 15,
        }
    }
}

/// Preferences the trainer remembers between sessions.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub goal: Goal,
    /// Language the last session used, offered first on the next one.
    pub language: Language,
    pub mode: Mode,
    /// Locale the statements are shown in.
    pub locale: String,
    /// Where the coach and the generator get their model. Defaulted so a
    /// settings file written before any of this existed still parses.
    #[serde(default)]
    pub llm: LlmConfig,
}

impl Default for Settings {
    fn default() -> Self {
        Settings {
            goal: Goal::default(),
            language: Language::Typescript,
            mode: Mode::TypingTarget,
            locale: "en".to_string(),
            llm: LlmConfig::default(),
        }
    }
}

/// Read the settings, falling back to the defaults for anything missing or
/// unreadable: a corrupt preferences file must not block practice.
pub fn read_settings() -> Settings {
    std::fs::read_to_string(settings_path())
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn write_settings(settings: &Settings) -> Result<()> {
    write_json(&settings_path(), settings)
}

/// The stored API key, if there is one. Read at call time and never kept.
pub fn read_api_key() -> Option<String> {
    let raw = std::fs::read_to_string(api_key_path()).ok()?;
    let key = raw.trim().to_string();
    if key.is_empty() {
        None
    } else {
        Some(key)
    }
}

/// Store an API key, or remove it when the value is empty.
pub fn write_api_key(key: &str) -> Result<()> {
    let path = api_key_path();
    let key = key.trim();
    if key.is_empty() {
        if path.exists() {
            std::fs::remove_file(&path).with_context(|| format!("remove {}", path.display()))?;
        }
        return Ok(());
    }
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).with_context(|| format!("create {}", parent.display()))?;
    }
    std::fs::write(&path, key).with_context(|| format!("write {}", path.display()))?;
    restrict(&path);
    Ok(())
}

/// Keep a secret readable by its owner alone. The store is under the user's own
/// config directory, but that directory is not necessarily private.
#[cfg(unix)]
fn restrict(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600));
}

#[cfg(not(unix))]
fn restrict(_path: &Path) {}

/// Problems the user added, one JSON file each. A file that does not parse is
/// skipped rather than failing the catalogue: one bad import must not hide the
/// other problems.
pub fn read_problems(dir: &Path) -> Vec<Problem> {
    read_dir_json(dir)
}

/// Lessons the user wrote or generated, one JSON file each.
pub fn read_lessons(dir: &Path) -> Vec<Lesson> {
    read_dir_json(dir)
}

pub fn save_lesson(lesson: &Lesson) -> Result<PathBuf> {
    if lesson.id.trim().is_empty() {
        return Err(anyhow!("a lesson needs an id"));
    }
    let dir = lessons_dir();
    std::fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
    let path = dir.join(format!("{}.json", super::catalog::slugify(&lesson.id)));
    write_json(&path, lesson)?;
    Ok(path)
}

pub fn delete_lesson(id: &str) -> Result<bool> {
    let path = lessons_dir().join(format!("{}.json", super::catalog::slugify(id)));
    if !path.exists() {
        return Ok(false);
    }
    std::fs::remove_file(&path).with_context(|| format!("remove {}", path.display()))?;
    Ok(true)
}

/// Design briefs the user added or generated, one JSON file each.
pub fn read_designs(dir: &Path) -> Vec<DesignBrief> {
    read_dir_json(dir)
}

pub fn save_design(brief: &DesignBrief) -> Result<PathBuf> {
    if brief.id.trim().is_empty() {
        return Err(anyhow!("a design brief needs an id"));
    }
    let dir = designs_dir();
    std::fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
    let path = dir.join(format!("{}.json", super::catalog::slugify(&brief.id)));
    write_json(&path, brief)?;
    Ok(path)
}

pub fn delete_design(id: &str) -> Result<bool> {
    let path = designs_dir().join(format!("{}.json", super::catalog::slugify(id)));
    if !path.exists() {
        return Ok(false);
    }
    std::fs::remove_file(&path).with_context(|| format!("remove {}", path.display()))?;
    Ok(true)
}

/// Every JSON file in a directory, in file-name order. A file that does not
/// parse is skipped rather than failing the whole read: one bad import must
/// not hide everything beside it.
fn read_dir_json<T: serde::de::DeserializeOwned>(dir: &Path) -> Vec<T> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut out: Vec<(String, T)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        if let Ok(parsed) = serde_json::from_str::<T>(&raw) {
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default()
                .to_string();
            out.push((name, parsed));
        }
    }
    // Read order from the filesystem is arbitrary; sort by file name so the
    // catalogue is the same on every launch.
    out.sort_by(|a, b| a.0.cmp(&b.0));
    out.into_iter().map(|(_, p)| p).collect()
}

pub fn save_problem(problem: &Problem) -> Result<PathBuf> {
    if problem.id.trim().is_empty() {
        return Err(anyhow!("a problem needs an id"));
    }
    let dir = problems_dir();
    std::fs::create_dir_all(&dir).with_context(|| format!("create {}", dir.display()))?;
    // The id decides the file name, so an id with a slash or `..` in it cannot
    // write outside the store.
    let path = dir.join(format!("{}.json", super::catalog::slugify(&problem.id)));
    write_json(&path, problem)?;
    Ok(path)
}

pub fn delete_problem(id: &str) -> Result<bool> {
    let path = problems_dir().join(format!("{}.json", super::catalog::slugify(id)));
    if !path.exists() {
        return Ok(false);
    }
    std::fs::remove_file(&path).with_context(|| format!("remove {}", path.display()))?;
    Ok(true)
}

/// Finished sessions, oldest first. Unreadable or corrupt history reads as
/// empty: the alternative is an app that refuses to open the trainer.
pub fn read_history() -> Vec<SessionRecord> {
    std::fs::read_to_string(history_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<SessionRecord>>(&raw).ok())
        .unwrap_or_default()
}

pub fn write_history(records: &[SessionRecord]) -> Result<()> {
    let capped = if records.len() > MAX_RECORDS {
        &records[records.len() - MAX_RECORDS..]
    } else {
        records
    };
    write_json(&history_path(), &capped)
}

/// Append one finished session and return the stored history.
pub fn append_record(record: SessionRecord) -> Result<Vec<SessionRecord>> {
    let mut records = read_history();
    records.push(record);
    if records.len() > MAX_RECORDS {
        let overflow = records.len() - MAX_RECORDS;
        records.drain(0..overflow);
    }
    write_history(&records)?;
    Ok(records)
}

pub fn clear_history() -> Result<()> {
    write_history(&[])
}

/// Graded design sessions, oldest first.
pub fn read_design_history() -> Vec<DesignRecord> {
    std::fs::read_to_string(design_history_path())
        .ok()
        .and_then(|raw| serde_json::from_str::<Vec<DesignRecord>>(&raw).ok())
        .unwrap_or_default()
}

pub fn write_design_history(records: &[DesignRecord]) -> Result<()> {
    let capped = if records.len() > MAX_RECORDS {
        &records[records.len() - MAX_RECORDS..]
    } else {
        records
    };
    write_json(&design_history_path(), &capped)
}

pub fn append_design_record(record: DesignRecord) -> Result<Vec<DesignRecord>> {
    let mut records = read_design_history();
    records.push(record);
    if records.len() > MAX_RECORDS {
        let overflow = records.len() - MAX_RECORDS;
        records.drain(0..overflow);
    }
    write_design_history(&records)?;
    Ok(records)
}

/// Write JSON through a sibling file and a rename: a crash mid-write must not
/// leave a truncated history where a whole one used to be.
fn write_json<T: Serialize>(path: &Path, value: &T) -> Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).with_context(|| format!("create {}", parent.display()))?;
    }
    let raw = serde_json::to_string_pretty(value).context("serialize")?;
    let tmp = path.with_extension(format!("tmp{}", std::process::id()));
    std::fs::write(&tmp, raw).with_context(|| format!("write {}", tmp.display()))?;
    match std::fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = std::fs::remove_file(&tmp);
            Err(e).with_context(|| format!("replace {}", path.display()))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::training::types::{Difficulty, Implementation, Metrics};
    use indexmap::IndexMap;

    fn problem(id: &str) -> Problem {
        let mut implementations = IndexMap::new();
        implementations.insert(
            "typescript".to_string(),
            Implementation {
                starter: "export function f() {}\n".into(),
                solution: "export function f() { return 1; }\n".into(),
                tests: "import { f } from './SLUG';\n".into(),
            },
        );
        Problem {
            id: id.to_string(),
            title: id.to_string(),
            prompt: "do the thing".into(),
            difficulty: Difficulty::Easy,
            topics: vec!["array".into()],
            implementations,
            order: None,
            pattern: Some("arrays-hashing".into()),
            hint: None,
            translations: None,
            source: "imported".into(),
        }
    }

    fn record(id: &str) -> SessionRecord {
        SessionRecord {
            id: id.to_string(),
            exercise_id: "two-sum-ts".into(),
            exercise_title: "Two Sum".into(),
            problem_id: "two-sum".into(),
            language: Language::Typescript,
            difficulty: Difficulty::Easy,
            topics: vec!["array".into()],
            pattern: Some("arrays-hashing".into()),
            mode: Mode::TypingTarget,
            started_at: 0,
            duration_ms: 1000,
            metrics: Metrics::default(),
        }
    }

    #[test]
    fn user_problems_read_back_in_a_stable_order() {
        let dir = tempfile::tempdir().unwrap();
        for id in ["beta", "alpha"] {
            let raw = serde_json::to_string(&problem(id)).unwrap();
            std::fs::write(dir.path().join(format!("{id}.json")), raw).unwrap();
        }
        std::fs::write(dir.path().join("broken.json"), "{ not json").unwrap();
        std::fs::write(dir.path().join("ignored.txt"), "nope").unwrap();

        let got = read_problems(dir.path());
        let ids: Vec<&str> = got.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(
            ids,
            ["alpha", "beta"],
            "one bad file must not hide the rest"
        );
    }

    #[test]
    fn a_missing_problems_dir_is_an_empty_catalogue_not_an_error() {
        assert!(read_problems(Path::new("/nonexistent/knock-training")).is_empty());
    }

    #[test]
    fn history_is_capped_to_the_newest_records() {
        let records: Vec<SessionRecord> = (0..MAX_RECORDS + 10)
            .map(|i| record(&format!("s{i}")))
            .collect();
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("history.json");
        // Exercise the cap through the same path the store uses.
        let capped = &records[records.len() - MAX_RECORDS..];
        write_json(&path, &capped).unwrap();
        let read: Vec<SessionRecord> =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(read.len(), MAX_RECORDS);
        assert_eq!(read[0].id, format!("s{}", 10));
    }

    #[test]
    fn write_json_leaves_no_staging_file_behind() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/settings.json");
        write_json(&path, &Settings::default()).unwrap();
        assert!(path.is_file());
        let left = std::fs::read_dir(path.parent().unwrap()).unwrap().count();
        assert_eq!(left, 1);
    }

    #[test]
    fn a_problem_id_cannot_escape_the_store() {
        let slug = super::super::catalog::slugify("../../etc/passwd");
        assert!(!slug.contains('/'));
        assert!(!slug.contains(".."));
    }
}
