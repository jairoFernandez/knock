// The Tauri commands the Train view calls, in one place.

import { invoke } from "@tauri-apps/api/core";
import type {
  CategoryInfo,
  CoachContext,
  Exercise,
  FinishedSession,
  GenerateOptions,
  GenerateReport,
  Language,
  Lesson,
  LessonRequest,
  LessonSummary,
  LlmConfig,
  LlmStatus,
  Overview,
  Settings,
  TestRun,
  Toolchain,
  Turn,
} from "./types";

export function overview(): Promise<Overview> {
  return invoke<Overview>("training_overview");
}

/**
 * The exercise to practise. This is the call that hands over the reference
 * solution, which is why it is made when a session starts and not when the
 * catalogue is listed.
 */
export function exercise(
  problemId: string,
  language: Language,
  locale?: string,
): Promise<Exercise> {
  return invoke<Exercise>("training_exercise", { problemId, language, locale });
}

/**
 * Run the exercise's tests against `code`. A failing test is a result, not an
 * error: only a store that cannot be written rejects.
 */
export function runTests(
  problemId: string,
  language: Language,
  code: string,
  locale?: string,
): Promise<TestRun> {
  return invoke<TestRun>("training_run_tests", { problemId, language, code, locale });
}

export function toolchain(language: Language): Promise<Toolchain> {
  return invoke<Toolchain>("training_toolchain", { language });
}

export function recordSession(session: FinishedSession): Promise<Overview> {
  return invoke<Overview>("training_record_session", { session });
}

export function saveSettings(settings: Settings): Promise<Overview> {
  return invoke<Overview>("training_settings_set", { settings });
}

export function lessons(): Promise<LessonSummary[]> {
  return invoke<LessonSummary[]>("training_lessons");
}

export function lesson(id: string): Promise<Lesson> {
  return invoke<Lesson>("training_lesson", { id });
}

export function lessonCategories(): Promise<CategoryInfo[]> {
  return invoke<CategoryInfo[]>("training_lesson_categories");
}

export function clearHistory(): Promise<Overview> {
  return invoke<Overview>("training_clear_history");
}

export function storeDir(): Promise<string> {
  return invoke<string>("training_store_dir");
}

/** Whether the endpoint answers, and which model it will really use. */
export function llmStatus(): Promise<LlmStatus> {
  return invoke<LlmStatus>("training_llm_status");
}

export function saveLlm(config: LlmConfig): Promise<Settings> {
  return invoke<Settings>("training_llm_set", { config });
}

/** Store an API key, or clear it with an empty string. It never comes back. */
export function saveLlmKey(key: string): Promise<boolean> {
  return invoke<boolean>("training_llm_key_set", { key });
}

/**
 * Write new problems with the model. Progress arrives as `GENERATE_EVENT`
 * events while this is in flight: on a local model it takes minutes.
 */
export function generateProblems(options: GenerateOptions): Promise<GenerateReport> {
  return invoke<GenerateReport>("training_generate", { options });
}

export function generateLesson(request: LessonRequest): Promise<Lesson> {
  return invoke<Lesson>("training_generate_lesson", { request });
}

/**
 * Ask the coach. The answer streams as `COACH_EVENT` events tagged with
 * `requestId`, so a reply the user has moved on from can be ignored.
 */
export function coachAsk(
  requestId: string,
  history: Turn[],
  context: CoachContext,
): Promise<string> {
  return invoke<string>("training_coach_ask", { requestId, history, context });
}

/** The next line assisted mode offers, or null. */
export function suggest(context: CoachContext, before: string): Promise<string | null> {
  return invoke<string | null>("training_suggest", { context, before });
}

export function deleteProblem(id: string): Promise<Overview> {
  return invoke<Overview>("training_delete_problem", { id });
}

export function deleteLesson(id: string): Promise<LessonSummary[]> {
  return invoke<LessonSummary[]>("training_delete_lesson", { id });
}
