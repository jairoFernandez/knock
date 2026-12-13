//! Commands behind the Train view. Thin by design: the content, the store and
//! every derived number live in `knock_core::training`, so the CLI and an agent
//! over MCP get the same answers without this file being involved.

use knock_core::training::{self, catalog, coach, design, generate, llm, runner, store};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Emitter;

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

/// Events the trainer emits while a model is working. A generation run takes
/// minutes on a local model, and a progress bar that cannot say what it is
/// doing is indistinguishable from a hung one.
pub const GENERATE_EVENT: &str = "training://generate";
pub const COACH_EVENT: &str = "training://coach-token";

/// Whether the configured endpoint is reachable, which model it will really
/// use, and what else is installed.
#[tauri::command]
pub async fn training_llm_status() -> training::LlmStatus {
    let settings = store::read_settings();
    let key = store::read_api_key();
    llm::ping(&settings.llm, key.as_deref()).await
}

#[tauri::command]
pub fn training_llm_set(config: training::LlmConfig) -> Result<training::Settings, String> {
    let mut settings = store::read_settings();
    settings.llm = config;
    store::write_settings(&settings).map_err(err_to_string)?;
    Ok(settings)
}

/// Store the API key for an OpenAI-compatible endpoint, or clear it with an
/// empty value. It is never read back out to the UI: the status says whether
/// one is held, not what it is.
#[tauri::command]
pub fn training_llm_key_set(key: String) -> Result<bool, String> {
    store::write_api_key(&key).map_err(err_to_string)?;
    Ok(store::read_api_key().is_some())
}

/// Write new problems with the model, keeping only the ones whose tests pass
/// against the solution and fail against the starter.
#[tauri::command]
pub async fn training_generate(
    app: tauri::AppHandle,
    options: generate::GenerateOptions,
) -> Result<generate::GenerateReport, String> {
    let now = now_ms();
    generate::generate_problems(&options, now, |progress| {
        let _ = app.emit(GENERATE_EVENT, &progress);
    })
    .await
    .map_err(err_to_string)
}

#[tauri::command]
pub async fn training_generate_lesson(
    app: tauri::AppHandle,
    request: generate::LessonRequest,
) -> Result<training::Lesson, String> {
    let now = now_ms();
    generate::generate_lesson(&request, now, |progress| {
        let _ = app.emit(GENERATE_EVENT, &progress);
    })
    .await
    .map_err(err_to_string)
}

/// Ask the coach. The reply is streamed as events so the answer appears while
/// it is being written; the whole text comes back as well, for the transcript.
#[tauri::command]
pub async fn training_coach_ask(
    app: tauri::AppHandle,
    request_id: String,
    history: Vec<training::Turn>,
    context: training::CoachContext,
) -> Result<String, String> {
    coach::ask(&history, &context, |token| {
        let _ = app.emit(
            COACH_EVENT,
            serde_json::json!({ "requestId": request_id, "token": token }),
        );
    })
    .await
    .map_err(err_to_string)
}

/// The next line assisted mode offers, or nothing. Accepting it costs a hint,
/// which the UI counts.
#[tauri::command]
pub async fn training_suggest(
    context: training::CoachContext,
    before: String,
) -> Result<Option<String>, String> {
    coach::suggest(&context, &before)
        .await
        .map_err(err_to_string)
}

/// Remove a problem the user added or generated. Bundled problems are not
/// stored as files, so one of those is reported as not removed rather than
/// silently doing nothing.
#[tauri::command]
pub fn training_delete_problem(id: String) -> Result<training::Overview, String> {
    let removed = store::delete_problem(&id).map_err(err_to_string)?;
    if !removed {
        return Err(format!("\"{id}\" is not one of your own problems"));
    }
    Ok(training::overview(now_ms()))
}

#[tauri::command]
pub fn training_delete_lesson(id: String) -> Result<Vec<training::LessonSummary>, String> {
    let removed = store::delete_lesson(&id).map_err(err_to_string)?;
    if !removed {
        return Err(format!("\"{id}\" is not one of your own lessons"));
    }
    Ok(training::lessons())
}

#[tauri::command]
pub fn training_designs() -> Vec<training::DesignSummary> {
    training::designs()
}

#[tauri::command]
pub fn training_design_categories() -> Vec<training::CategoryInfo> {
    catalog::design_categories()
}

/// The brief to work on. The reference notes are not in it: they are this
/// exercise's solution, and they are fetched only when the user asks.
#[tauri::command]
pub fn training_design(id: String) -> Result<design::DesignTask, String> {
    catalog::find_design(&id)
        .map(design::DesignTask::from)
        .ok_or_else(|| format!("no design brief with id \"{id}\""))
}

#[tauri::command]
pub fn training_design_reference(id: String) -> Result<String, String> {
    catalog::find_design(&id)
        .map(|b| b.reference)
        .ok_or_else(|| format!("no design brief with id \"{id}\""))
}

/// Judge an answer against the brief's rubric. A failing point is a result, not
/// an error: only an unreachable model or an empty answer rejects.
#[tauri::command]
pub async fn training_design_evaluate(
    id: String,
    answer: String,
    locale: Option<String>,
) -> Result<training::Grade, String> {
    let brief =
        catalog::find_design(&id).ok_or_else(|| format!("no design brief with id \"{id}\""))?;
    let locale = locale.unwrap_or_else(|| store::read_settings().locale);
    design::grade(&brief, &answer, &locale)
        .await
        .map_err(err_to_string)
}

#[tauri::command]
pub fn training_design_record(
    session: training::FinishedDesign,
) -> Result<Vec<training::DesignSummary>, String> {
    training::record_design(session).map_err(err_to_string)
}

/// Write a new brief with the model. Progress arrives on `GENERATE_EVENT`: the
/// brief is graded against its own rubric before it is kept, which is most of
/// the wait.
#[tauri::command]
pub async fn training_generate_design(
    app: tauri::AppHandle,
    request: design::DesignRequest,
) -> Result<training::DesignBrief, String> {
    let now = now_ms();
    design::generate_design(&request, now, |progress| {
        let _ = app.emit(GENERATE_EVENT, &progress);
    })
    .await
    .map_err(err_to_string)
}

#[tauri::command]
pub fn training_delete_design(id: String) -> Result<Vec<training::DesignSummary>, String> {
    let removed = store::delete_design(&id).map_err(err_to_string)?;
    if !removed {
        return Err(format!("\"{id}\" is not one of your own briefs"));
    }
    Ok(training::designs())
}
