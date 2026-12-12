// The Tauri commands the Train view calls, in one place.

import { invoke } from "@tauri-apps/api/core";
import type {
  CategoryInfo,
  Exercise,
  FinishedSession,
  Language,
  Lesson,
  LessonSummary,
  Overview,
  Settings,
  TestRun,
  Toolchain,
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
