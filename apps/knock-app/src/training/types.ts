// The payloads `knock_core::training` serialises. Kept in one file so a change
// on the Rust side has one place to land on this one.

import type { Metrics } from "./metrics.js";

export type Difficulty = "easy" | "medium" | "hard";
export type Language = "typescript" | "javascript" | "python";
export type Mode = "typing-target" | "assisted" | "tdd" | "blind";

export interface PatternInfo {
  id: string;
  label: string;
  description: string;
  icon: string;
}

export interface CategoryInfo {
  id: string;
  label: string;
  description: string;
  icon: string;
}

export interface ProblemProgress {
  problemId: string;
  attempts: number;
  solved: boolean;
  bestWpm: number | null;
  lastAttemptAt: number | null;
}

export interface ProblemSummary {
  id: string;
  title: string;
  difficulty: Difficulty;
  topics: string[];
  pattern: string | null;
  source: string;
  languages: Language[];
  hasHint: boolean;
  progress: ProblemProgress | null;
  lessonId: string | null;
}

export interface Exercise {
  id: string;
  problemId: string;
  title: string;
  prompt: string;
  language: Language;
  difficulty: Difficulty;
  topics: string[];
  pattern: string | null;
  hint: string | null;
  starter: string;
  solution: string;
  tests: string;
  slug: string;
  source: string;
  locale: string;
  translated: boolean;
}

export interface PatternProgress {
  pattern: string;
  total: number;
  solved: number;
  attempted: number;
}

export interface TopicStat {
  topic: string;
  attempts: number;
  passRate: number;
  avgAccuracy: number;
}

export interface RecentPoint {
  at: number;
  wpm: number;
  accuracy: number;
  passed: boolean;
}

export interface PerformanceStats {
  totalSessions: number;
  totalPracticeMs: number;
  avgWpm: number;
  avgAccuracy: number;
  bestWpm: number;
  passRate: number;
  weakestTopics: TopicStat[];
  recent: RecentPoint[];
}

export interface StreakStats {
  current: number;
  best: number;
  lastPracticeDay: string | null;
  practisedToday: boolean;
  totalDays: number;
}

export interface Goal {
  problems: number;
  minutes: number;
}

export interface GoalProgress {
  goal: Goal;
  problems: number;
  minutes: number;
  problemsMet: boolean;
  minutesMet: boolean;
  met: boolean;
  percent: number;
}

export interface DayActivity {
  day: string;
  problems: number;
  minutes: number;
}

export type LlmProvider = "ollama" | "openai";

export interface LlmConfig {
  provider: LlmProvider;
  /** Empty means the provider's default. */
  baseUrl: string;
  /** Empty means "whatever is installed", resolved per call on Ollama. */
  model: string;
  temperature: number;
  timeoutMs: number;
}

export interface LlmModel {
  name: string;
  size?: number | null;
}

export interface LlmStatus {
  ok: boolean;
  provider: LlmProvider;
  url: string;
  /** The model requests will really use, which is not always the one asked for. */
  model: string;
  models: LlmModel[];
  warning?: string | null;
  error?: string | null;
  /** Whether a key is stored. Never the key itself. */
  hasKey: boolean;
}

export interface Settings {
  goal: Goal;
  language: Language;
  mode: Mode;
  locale: string;
  llm: LlmConfig;
}

export interface Overview {
  settings: Settings;
  patterns: PatternInfo[];
  problems: ProblemSummary[];
  patternProgress: PatternProgress[];
  stats: PerformanceStats;
  streaks: StreakStats;
  goal: GoalProgress;
  activity: DayActivity[];
  weakTopics: string[];
}

export interface LessonSummary {
  id: string;
  category: string;
  title: string;
  summary: string;
  pattern: string | null;
  practice: string[];
  sections: number;
}

export interface LessonSection {
  id: string;
  heading: string;
  body: string;
}

export interface LessonComplexity {
  time?: { best?: string; average?: string; worst?: string };
  space?: string;
  stable?: boolean;
  note?: string;
}

export interface Lesson {
  id: string;
  category: string;
  title: string;
  summary: string;
  pattern: string | null;
  order: number | null;
  sections: LessonSection[];
  complexity: LessonComplexity | null;
  code: Partial<Record<string, string>>;
  view: string | null;
  practice: string[];
}

export interface TestRun {
  passed: boolean;
  output: string;
  durationMs: number;
  exitCode: number | null;
  command: string;
  timedOut: boolean;
  dir: string;
}

export interface Toolchain {
  language: Language;
  program: string;
  available: boolean;
  version: string | null;
  hint: string;
  detail: string | null;
}

export interface GenerateOptions {
  pattern: string | null;
  difficulty: Difficulty;
  languages: Language[];
  count: number;
  /** A statement of your own, instead of one the model invents. */
  fromPrompt?: string | null;
}

export interface GenerateProgress {
  index: number;
  total: number;
  attempt: number;
  stage: "asking" | "repairing" | "verifying" | "saved" | "rejected";
  detail: string;
}

export interface GeneratedProblem {
  id: string;
  title: string;
  languages: Language[];
}

export interface GenerateReport {
  saved: GeneratedProblem[];
  rejected: string[];
  /** The one sentence worth showing when nothing was saved. */
  cause: string;
}

export interface LessonRequest {
  topic: string;
  category: string;
  pattern?: string | null;
}

/** What the coach is told about the session, so its answer is about it. */
export interface CoachContext {
  problemId?: string | null;
  language?: Language | null;
  code?: string | null;
  locale?: string | null;
}

export interface Turn {
  role: "user" | "assistant";
  content: string;
}

export interface FinishedSession {
  problemId: string;
  language: Language;
  mode: Mode;
  startedAt: number;
  durationMs: number;
  metrics: Metrics;
}

export interface RubricItem {
  id: string;
  title: string;
  detail: string;
}

export interface DesignProgress {
  briefId: string;
  attempts: number;
  bestScore: number;
  lastScore: number;
  lastAttemptAt: number | null;
}

export interface DesignSummary {
  id: string;
  title: string;
  category: string;
  difficulty: Difficulty;
  topics: string[];
  source: string;
  rubricPoints: number;
  progress: DesignProgress | null;
}

/** A brief to work on. The reference notes are fetched separately, on request. */
export interface DesignTask {
  id: string;
  title: string;
  category: string;
  difficulty: Difficulty;
  scenario: string;
  requirements: string[];
  constraints: string[];
  rubric: RubricItem[];
  topics: string[];
  source: string;
}

export type Coverage = "covered" | "partial" | "missing";

export interface ItemVerdict {
  id: string;
  title: string;
  verdict: Coverage;
  comment: string;
}

export interface Grade {
  /** 0-100, computed in the core from the verdicts below. */
  score: number;
  items: ItemVerdict[];
  strengths: string[];
  gaps: string[];
  questions: string[];
  summary: string;
}

export interface DesignRequest {
  topic: string;
  category: string;
  difficulty?: Difficulty | null;
}

export interface FinishedDesign {
  briefId: string;
  startedAt: number;
  durationMs: number;
  grade: Grade;
  revisions: number;
  revealed: boolean;
  words: number;
}

export const LANGUAGE_LABELS: Record<Language, string> = {
  typescript: "TypeScript",
  javascript: "JavaScript",
  python: "Python",
};

export const GENERATE_EVENT = "training://generate";
export const COACH_EVENT = "training://coach-token";

export const DIFFICULTY_BADGE: Record<Difficulty, string> = {
  easy: "E",
  medium: "M",
  hard: "H",
};
