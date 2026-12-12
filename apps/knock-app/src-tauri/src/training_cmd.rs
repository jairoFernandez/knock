//! Commands behind the Train view. Thin by design: the content, the store and
//! every derived number live in `knock_core::training`, so the CLI and an agent
//! over MCP get the same answers without this file being involved.

use knock_core::training::{self, catalog, runner, store};
use std::time::{SystemTime, UNIX_EPOCH};

fn err_to_string<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[tauri::command]
pub fn training_overview() -> training::Overview {
    training::overview(now_ms())
}

/// The exercise for a problem in one language: statement, starter, solution and
/// tests. This is the one call that hands over a solution, and it is made when
/// a session starts.
#[tauri::command]
pub fn training_exercise(
    problem_id: String,
    language: String,
    locale: Option<String>,
) -> Result<training::Exercise, String> {
    let language = training::Language::from_id(&language)
        .ok_or_else(|| format!("unknown language \"{language}\""))?;
    let locale = locale.unwrap_or_else(|| store::read_settings().locale);
    catalog::exercise_for(&problem_id, language, &locale).map_err(err_to_string)
}

#[tauri::command]
pub fn training_record_session(
    session: training::FinishedSession,
) -> Result<training::Overview, String> {
    training::record_session(session, now_ms()).map_err(err_to_string)
}

#[tauri::command]
pub fn training_settings_set(settings: training::Settings) -> Result<training::Overview, String> {
    store::write_settings(&settings).map_err(err_to_string)?;
    Ok(training::overview(now_ms()))
}

/// Run the exercise's tests against what the user has typed.
///
/// The code is sent up rather than read from the editor's file, because in
/// typing-target mode there is no file: the buffer is a prefix of the solution
/// and lives in the UI until the session ends.
#[tauri::command]
pub async fn training_run_tests(
    problem_id: String,
    language: String,
    code: String,
    locale: Option<String>,
) -> Result<runner::TestRun, String> {
    let language = training::Language::from_id(&language)
        .ok_or_else(|| format!("unknown language \"{language}\""))?;
    let locale = locale.unwrap_or_else(|| store::read_settings().locale);
    let exercise = catalog::exercise_for(&problem_id, language, &locale).map_err(err_to_string)?;
    runner::run_tests(&exercise, &code)
        .await
        .map_err(err_to_string)
}

/// Whether the tool a language's tests need is installed. Asked before a
/// session offers a mode that depends on it.
#[tauri::command]
pub async fn training_toolchain(language: String) -> Result<runner::Toolchain, String> {
    let language = training::Language::from_id(&language)
        .ok_or_else(|| format!("unknown language \"{language}\""))?;
    Ok(runner::toolchain(language).await)
}

#[tauri::command]
pub fn training_lessons() -> Vec<training::LessonSummary> {
    training::lessons()
}

#[tauri::command]
pub fn training_lesson(id: String) -> Result<training::Lesson, String> {
    catalog::find_lesson(&id).ok_or_else(|| format!("no lesson with id \"{id}\""))
}

#[tauri::command]
pub fn training_lesson_categories() -> Vec<training::CategoryInfo> {
    catalog::lesson_categories()
}

#[tauri::command]
pub fn training_clear_history() -> Result<training::Overview, String> {
    store::clear_history().map_err(err_to_string)?;
    Ok(training::overview(now_ms()))
}

/// Where the trainer keeps its files, for the "open folder" button. The
/// directory is created here: nothing has written to it before the first
/// session, and a button that opens a path that does not exist is a bug.
#[tauri::command]
pub fn training_store_dir() -> String {
    let dir = store::store_dir();
    let _ = std::fs::create_dir_all(&dir);
    dir.display().to_string()
}
