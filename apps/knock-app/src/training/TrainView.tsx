import { useCallback, useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ConfirmDialog } from "../ConfirmDialog";
import { CodeBlock } from "./CodeBlock";
import { CoachPane } from "./CoachPane";
import { DesignView } from "./DesignView";
import { scoreBand } from "./designAnswer";
import { StudioPane } from "./StudioPane";
import { markdownToHtml } from "../notesMarkdown";
import { t } from "../i18n";
import * as api from "./api";
import { formatAccuracy, formatDuration, type Metrics } from "./metrics";
import { PracticeView } from "./PracticeView";
import {
  DIFFICULTY_BADGE,
  LANGUAGE_LABELS,
  type CategoryInfo,
  type DesignSummary,
  type DesignTask,
  type Exercise,
  type Grade,
  type Lesson,
  type LessonSummary,
  type Mode,
  type Overview,
  type ProblemSummary,
  type Settings,
} from "./types";

/** The modes that work today, and why the others do not yet. */
const MODES: { id: Mode; label: string; blurb: string; ready: boolean }[] = [
  {
    id: "typing-target",
    label: "Typing target",
    blurb: "The solution as ghost text; only the correct character advances.",
    ready: true,
  },
  {
    id: "tdd",
    label: "TDD",
    blurb: "The failing tests are the statement; you write the implementation.",
    ready: true,
  },
  {
    id: "blind",
    label: "Blind",
    blurb: "No statement, no ghost text. Pure recall.",
    ready: true,
  },
  {
    id: "assisted",
    label: "Assisted",
    blurb: "The model offers the next line after a pause. Tab takes it, and it costs a hint.",
    ready: true,
  },
];

type Pane =
  | { kind: "dashboard" }
  | { kind: "studio" }
  | { kind: "coach" }
  | { kind: "practice"; exercise: Exercise; mode: Mode }
  | { kind: "summary"; exercise: Exercise; mode: Mode; metrics: Metrics; durationMs: number }
  | { kind: "lesson"; lesson: Lesson }
  | { kind: "design"; task: DesignTask }
  | {
      kind: "design-summary";
      task: DesignTask;
      grade: Grade;
      revisions: number;
      durationMs: number;
    };

export interface TrainRequest {
  kind: "problem" | "lesson" | "design";
  id: string;
}

interface Props {
  /** What to open, asked for from outside (the global search). */
  request?: TrainRequest | null;
  onRequestDone?: () => void;
}

export function TrainView({ request, onRequestDone }: Props) {
  const [data, setData] = useState<Overview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tab, setTab] = useState<"practice" | "learn" | "design">("practice");
  const [lessons, setLessons] = useState<LessonSummary[]>([]);
  const [categories, setCategories] = useState<CategoryInfo[]>([]);
  const [designs, setDesigns] = useState<DesignSummary[]>([]);
  const [designCategories, setDesignCategories] = useState<CategoryInfo[]>([]);
  const [deletingBrief, setDeletingBrief] = useState<DesignSummary | null>(null);
  const [pane, setPane] = useState<Pane>({ kind: "dashboard" });
  const [picking, setPicking] = useState<ProblemSummary | null>(null);
  const [deleting, setDeleting] = useState<ProblemSummary | null>(null);
  const [filter, setFilter] = useState("");

  const load = useCallback(async () => {
    try {
      setData(await api.overview());
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const loadLessons = useCallback(async () => {
    try {
      const [list, cats] = await Promise.all([api.lessons(), api.lessonCategories()]);
      setLessons(list);
      setCategories(cats);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  // The Learn list is 84 lessons of prose; fetch its index once, lazily. The
  // Studio needs the categories before that, to offer them.
  useEffect(() => {
    if (lessons.length > 0) return;
    if (tab !== "learn" && pane.kind !== "studio") return;
    void loadLessons();
  }, [tab, pane.kind, lessons.length, loadLessons]);

  const loadDesigns = useCallback(async () => {
    try {
      const [list, cats] = await Promise.all([api.designs(), api.designCategories()]);
      setDesigns(list);
      setDesignCategories(cats);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  // Same reason as the lessons: the Studio offers the categories, so it needs
  // them before the design tab has ever been opened.
  useEffect(() => {
    if (designs.length > 0) return;
    if (tab !== "design" && pane.kind !== "studio") return;
    void loadDesigns();
  }, [tab, pane.kind, designs.length, loadDesigns]);

  async function openDesign(id: string) {
    try {
      setPane({ kind: "design", task: await api.design(id) });
    } catch (e) {
      setError(String(e));
    }
  }

  async function fileDesign(
    task: DesignTask,
    result: { grade: Grade; revisions: number; revealed: boolean; words: number; durationMs: number },
  ) {
    try {
      setDesigns(
        await api.recordDesign({
          briefId: task.id,
          startedAt: Date.now() - result.durationMs,
          durationMs: result.durationMs,
          grade: result.grade,
          revisions: result.revisions,
          revealed: result.revealed,
          words: result.words,
        }),
      );
    } catch (e) {
      setError(String(e));
    }
    setPane({
      kind: "design-summary",
      task,
      grade: result.grade,
      revisions: result.revisions,
      durationMs: result.durationMs,
    });
  }

  async function removeBrief(brief: DesignSummary) {
    setDeletingBrief(null);
    try {
      setDesigns(await api.deleteDesign(brief.id));
      setPane({ kind: "dashboard" });
    } catch (e) {
      setError(String(e));
    }
  }

  async function start(problem: ProblemSummary, language: string, mode: Mode) {
    setPicking(null);
    try {
      const exercise = await api.exercise(
        problem.id,
        language as Settings["language"],
        data?.settings.locale,
      );
      setPane({ kind: "practice", exercise, mode });
      if (data) {
        // Remember the choice, so the next session opens on it.
        const next: Settings = {
          ...data.settings,
          language: language as Settings["language"],
          mode,
        };
        setData(await api.saveSettings(next));
      }
    } catch (e) {
      setError(String(e));
    }
  }

  async function finish(
    exercise: Exercise,
    mode: Mode,
    result: { metrics: Metrics; startedAt: number; durationMs: number },
  ) {
    setPane({
      kind: "summary",
      exercise,
      mode,
      metrics: result.metrics,
      durationMs: result.durationMs,
    });
    try {
      setData(
        await api.recordSession({
          problemId: exercise.problemId,
          language: exercise.language,
          mode,
          startedAt: result.startedAt,
          durationMs: result.durationMs,
          metrics: result.metrics,
        }),
      );
    } catch (e) {
      setError(String(e));
    }
  }

  async function removeProblem(problem: ProblemSummary) {
    setDeleting(null);
    setPicking(null);
    try {
      setData(await api.deleteProblem(problem.id));
      setPane({ kind: "dashboard" });
    } catch (e) {
      setError(String(e));
    }
  }

  async function openLesson(id: string) {
    try {
      setPane({ kind: "lesson", lesson: await api.lesson(id) });
    } catch (e) {
      setError(String(e));
    }
  }

  useEffect(() => {
    if (!request || !data) return;
    if (request.kind === "problem") {
      setTab("practice");
      setPicking(data.problems.find((p) => p.id === request.id) ?? null);
    } else if (request.kind === "lesson") {
      setTab("learn");
      void openLesson(request.id);
    } else {
      setTab("design");
      void openDesign(request.id);
    }
    onRequestDone?.();
  }, [request, data, onRequestDone]);

  if (!data) {
    return (
      <div className="train train-loading">
        {error ? <div className="train-error">{error}</div> : <span>{t("Loading…")}</span>}
      </div>
    );
  }

  return (
    <div className="train">
      <div className="train-side">
        <div className="train-tabs">
          <button
            className={tab === "practice" ? "active" : ""}
            onClick={() => setTab("practice")}
          >
            {t("Practice")}
          </button>
          <button className={tab === "learn" ? "active" : ""} onClick={() => setTab("learn")}>
            {t("Learn")}
          </button>
          <button className={tab === "design" ? "active" : ""} onClick={() => setTab("design")}>
            {t("Design")}
          </button>
        </div>
        <input
          className="train-filter"
          value={filter}
          placeholder={
            tab === "practice"
              ? t("Filter problems…")
              : tab === "learn"
                ? t("Filter lessons…")
                : t("Filter briefs…")
          }
          onChange={(e) => setFilter(e.target.value)}
        />
        {tab === "practice" && (
          <Catalog
            data={data}
            filter={filter}
            onPick={setPicking}
            onDashboard={() => setPane({ kind: "dashboard" })}
            onStudio={() => setPane({ kind: "studio" })}
            onCoach={() => setPane({ kind: "coach" })}
          />
        )}
        {tab === "learn" && (
          <LessonList
            lessons={lessons}
            categories={categories}
            filter={filter}
            onOpen={openLesson}
          />
        )}
        {tab === "design" && (
          <DesignList
            designs={designs}
            categories={designCategories}
            filter={filter}
            onOpen={(id) => void openDesign(id)}
            onDelete={setDeletingBrief}
          />
        )}
      </div>
      <div className="train-main">
        {error && (
          <div className="train-error" onClick={() => setError(null)}>
            {error}
          </div>
        )}
        {pane.kind === "dashboard" && (
          <Dash data={data} onReload={load} onData={setData} onError={setError} />
        )}
        {pane.kind === "studio" && (
          <StudioPane
            data={data}
            categories={categories}
            onData={setData}
            onLessonsChanged={() => void loadLessons()}
            onOpenLesson={(id) => {
              setTab("learn");
              void openLesson(id);
            }}
            designCategories={designCategories}
            onDesignsChanged={() => void loadDesigns()}
            onOpenDesign={(id) => {
              setTab("design");
              void openDesign(id);
            }}
          />
        )}
        {pane.kind === "coach" && (
          <CoachPane
            context={{ locale: data.settings.locale }}
            onClose={() => setPane({ kind: "dashboard" })}
          />
        )}
        {pane.kind === "practice" && (
          <PracticeView
            key={`${pane.exercise.id}-${pane.mode}`}
            exercise={pane.exercise}
            mode={pane.mode}
            locale={data.settings.locale}
            onFinish={(result) => void finish(pane.exercise, pane.mode, result)}
            onExit={() => setPane({ kind: "dashboard" })}
          />
        )}
        {pane.kind === "summary" && (
          <Summary
            pane={pane}
            onAgain={() => {
              const problem = data.problems.find((p) => p.id === pane.exercise.problemId);
              if (problem) void start(problem, pane.exercise.language, pane.mode);
            }}
            onClose={() => setPane({ kind: "dashboard" })}
          />
        )}
        {pane.kind === "design" && (
          <DesignView
            key={pane.task.id}
            task={pane.task}
            locale={data.settings.locale}
            onFinish={(result) => void fileDesign(pane.task, result)}
            onExit={() => setPane({ kind: "dashboard" })}
          />
        )}
        {pane.kind === "design-summary" && (
          <DesignSummaryPane
            pane={pane}
            onAgain={() => void openDesign(pane.task.id)}
            onClose={() => setPane({ kind: "dashboard" })}
          />
        )}
        {pane.kind === "lesson" && (
          <LessonPane
            lesson={pane.lesson}
            problems={data.problems}
            onPractise={(problem) => setPicking(problem)}
          />
        )}
      </div>
      {picking && (
        <StartPicker
          problem={picking}
          settings={data.settings}
          onStart={(language, mode) => void start(picking, language, mode)}
          onDelete={() => setDeleting(picking)}
          onCancel={() => setPicking(null)}
        />
      )}
      {deletingBrief && (
        <ConfirmDialog
          title="Delete this brief"
          message="It was generated into your store rather than bundled with the app, so deleting it removes it for good. Graded attempts stay."
          confirmLabel="Delete it"
          onConfirm={() => void removeBrief(deletingBrief)}
          onCancel={() => setDeletingBrief(null)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title="Delete this problem"
          message="It was added to your store rather than bundled with the app, so deleting it removes it for good. Recorded sessions stay."
          confirmLabel="Delete it"
          onConfirm={() => void removeProblem(deleting)}
          onCancel={() => setDeleting(null)}
        />
      )}
    </div>
  );
}

/** The catalogue, grouped by interview pattern — a study plan, not a list. */
function Catalog({
  data,
  filter,
  onPick,
  onDashboard,
  onStudio,
  onCoach,
}: {
  data: Overview;
  filter: string;
  onPick: (p: ProblemSummary) => void;
  onDashboard: () => void;
  onStudio: () => void;
  onCoach: () => void;
}) {
  const needle = filter.trim().toLowerCase();
  const groups = useMemo(() => {
    const byPattern = new Map<string, ProblemSummary[]>();
    for (const problem of data.problems) {
      if (
        needle &&
        !problem.title.toLowerCase().includes(needle) &&
        !problem.topics.some((topic) => topic.includes(needle))
      ) {
        continue;
      }
      const key = problem.pattern ?? "other";
      const list = byPattern.get(key) ?? [];
      list.push(problem);
      byPattern.set(key, list);
    }
    // Pattern order comes from the backend's own list, so the sidebar reads as
    // the syllabus it is meant to be.
    const order = [...data.patterns.map((p) => p.id), "other"];
    return order
      .filter((id) => byPattern.has(id))
      .map((id) => ({
        id,
        info: data.patterns.find((p) => p.id === id),
        problems: byPattern.get(id) ?? [],
        progress: data.patternProgress.find((p) => p.pattern === id),
      }));
  }, [data, needle]);

  return (
    <div className="train-list">
      <div className="train-links">
        <button className="train-dash-link" onClick={onDashboard}>
          {t("Dashboard")}
        </button>
        <button className="train-dash-link" onClick={onStudio}>
          {t("Studio")}
        </button>
        <button className="train-dash-link" onClick={onCoach}>
          {t("Coach")}
        </button>
      </div>
      {groups.map((group) => (
        <div key={group.id} className="train-group">
          <div className="train-group-head" title={group.info?.description}>
            <span className="train-group-label">{group.info?.label ?? t("Other")}</span>
            {group.progress && (
              <span className="train-group-count">
                {group.progress.solved}/{group.progress.total}
              </span>
            )}
          </div>
          {group.problems.map((problem) => (
            <button
              key={problem.id}
              className={`train-problem${problem.progress?.solved ? " solved" : ""}`}
              onClick={() => onPick(problem)}
              title={problem.topics.join(", ")}
            >
              <span className={`train-badge ${problem.difficulty}`}>
                {DIFFICULTY_BADGE[problem.difficulty]}
              </span>
              <span className="train-problem-title">{problem.title}</span>
              {problem.progress?.bestWpm != null && (
                <span className="train-problem-wpm">{problem.progress.bestWpm} {t("wpm")}</span>
              )}
              {problem.progress?.solved && <span className="train-solved">✓</span>}
            </button>
          ))}
        </div>
      ))}
      {groups.length === 0 && <div className="train-empty">{t("Nothing matches.")}</div>}
    </div>
  );
}

function LessonList({
  lessons,
  categories,
  filter,
  onOpen,
}: {
  lessons: LessonSummary[];
  categories: CategoryInfo[];
  filter: string;
  onOpen: (id: string) => void;
}) {
  const needle = filter.trim().toLowerCase();
  const groups = useMemo(() => {
    const byCategory = new Map<string, LessonSummary[]>();
    for (const lesson of lessons) {
      if (
        needle &&
        !lesson.title.toLowerCase().includes(needle) &&
        !lesson.summary.toLowerCase().includes(needle)
      ) {
        continue;
      }
      const list = byCategory.get(lesson.category) ?? [];
      list.push(lesson);
      byCategory.set(lesson.category, list);
    }
    const order = [...categories.map((c) => c.id), ...byCategory.keys()];
    return [...new Set(order)]
      .filter((id) => byCategory.has(id))
      .map((id) => ({
        id,
        info: categories.find((c) => c.id === id),
        lessons: byCategory.get(id) ?? [],
      }));
  }, [lessons, categories, needle]);

  if (lessons.length === 0) return <div className="train-empty">{t("Loading…")}</div>;

  return (
    <div className="train-list">
      {groups.map((group) => (
        <div key={group.id} className="train-group">
          <div className="train-group-head" title={group.info?.description}>
            <span className="train-group-label">{group.info?.label ?? group.id}</span>
            <span className="train-group-count">{group.lessons.length}</span>
          </div>
          {group.lessons.map((lesson) => (
            <button
              key={lesson.id}
              className="train-problem"
              onClick={() => onOpen(lesson.id)}
              title={lesson.summary}
            >
              <span className="train-problem-title">{lesson.title}</span>
            </button>
          ))}
        </div>
      ))}
      {groups.length === 0 && <div className="train-empty">{t("Nothing matches.")}</div>}
    </div>
  );
}

function Dash({
  data,
  onReload,
  onData,
  onError,
}: {
  data: Overview;
  onReload: () => void;
  onData: (next: Overview) => void;
  onError: (message: string) => void;
}) {
  const { stats, streaks, goal, activity } = data;
  const busiest = Math.max(1, ...activity.map((d) => d.minutes));
  const [editingGoal, setEditingGoal] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [dir, setDir] = useState<string | null>(null);

  useEffect(() => {
    api.storeDir().then(setDir, () => setDir(null));
  }, []);

  async function saveGoal(problems: number, minutes: number) {
    setEditingGoal(false);
    try {
      onData(await api.saveSettings({ ...data.settings, goal: { problems, minutes } }));
    } catch (e) {
      onError(String(e));
    }
  }

  async function clearHistory() {
    setConfirmClear(false);
    try {
      onData(await api.clearHistory());
    } catch (e) {
      onError(String(e));
    }
  }

  return (
    <div className="train-dash">
      <div className="train-dash-head">
        <h2>{t("Your practice")}</h2>
        <button onClick={onReload}>{t("Refresh")}</button>
      </div>

      <div className="train-cards">
        <div className="train-card">
          <span className="train-card-value">{streaks.current}</span>
          <span className="train-card-label">{t("day streak")}</span>
          <span className="train-card-note">
            {t("best {count}", { count: streaks.best })} · {t("{count} days practised", { count: streaks.totalDays })}
          </span>
        </div>
        <div className="train-card">
          <span className="train-card-value">{stats.avgWpm}</span>
          <span className="train-card-label">{t("avg wpm")}</span>
          <span className="train-card-note">{t("best {count}", { count: stats.bestWpm })}</span>
        </div>
        <div className="train-card">
          <span className="train-card-value">{formatAccuracy(stats.avgAccuracy)}</span>
          <span className="train-card-label">{t("accuracy")}</span>
          <span className="train-card-note">
            {t("{percent} solved", { percent: formatAccuracy(stats.passRate) })}
          </span>
        </div>
        <div className="train-card">
          <span className="train-card-value">{stats.totalSessions}</span>
          <span className="train-card-label">{t("sessions")}</span>
          <span className="train-card-note">
            {formatDuration(stats.totalPracticeMs)} {t("practised")}
          </span>
        </div>
      </div>

      <div className="train-goal">
        <div className="train-goal-head">
          <span>
            {t("Today")}: {goal.problems}/{goal.goal.problems} {t("problems")} ·{" "}
            {goal.minutes}/{goal.goal.minutes} {t("minutes")}{" "}
            <button className="train-inline-btn" onClick={() => setEditingGoal((v) => !v)}>
              {t("edit")}
            </button>
          </span>
          <span className={goal.met ? "train-goal-met" : ""}>
            {goal.met ? t("goal met") : `${goal.percent}%`}
          </span>
        </div>
        {editingGoal && <GoalEditor goal={goal.goal} onSave={saveGoal} />}
        <div className="train-goal-bar">
          <div
            className={`train-goal-fill${goal.met ? " met" : ""}`}
            style={{ width: `${goal.percent}%` }}
          />
        </div>
      </div>

      <div className="train-activity">
        <h3>{t("Last 30 days")}</h3>
        <div className="train-activity-row">
          {activity.map((day) => (
            <span
              key={day.day}
              className={`train-activity-cell${day.problems > 0 ? " on" : ""}`}
              style={
                day.problems > 0
                  ? { opacity: 0.35 + 0.65 * Math.min(1, day.minutes / busiest) }
                  : undefined
              }
              title={`${day.day}: ${day.problems} · ${day.minutes} min`}
            />
          ))}
        </div>
      </div>

      {stats.weakestTopics.length > 0 && (
        <div className="train-weak">
          <h3>{t("Where you keep slipping")}</h3>
          <table className="train-table">
            <thead>
              <tr>
                <th>{t("Topic")}</th>
                <th>{t("Attempts")}</th>
                <th>{t("Solved")}</th>
                <th>{t("Accuracy")}</th>
              </tr>
            </thead>
            <tbody>
              {stats.weakestTopics.map((topic) => (
                <tr key={topic.topic}>
                  <td>{topic.topic}</td>
                  <td>{topic.attempts}</td>
                  <td>{formatAccuracy(topic.passRate)}</td>
                  <td>{formatAccuracy(topic.avgAccuracy)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {stats.totalSessions === 0 && (
        <p className="train-empty-note">
          {t("Pick a problem on the left to start. Nothing is sent anywhere: the catalogue ships with the app and your history stays on this machine.")}
        </p>
      )}

      <div className="train-dash-foot">
        {dir && (
          <span className="train-dash-path" title={dir}>
            {t("Stored in")} <code>{dir}</code>
            <button
              className="train-inline-btn"
              onClick={() => void invoke("open_in_file_manager", { path: dir })}
            >
              {t("open")}
            </button>
          </span>
        )}
        {stats.totalSessions > 0 && (
          <button className="danger" onClick={() => setConfirmClear(true)}>
            {t("Clear history")}
          </button>
        )}
      </div>

      {confirmClear && (
        <ConfirmDialog
          title="Clear practice history"
          message="Every recorded session goes, with the streak and the stats. The problems and lessons stay."
          confirmLabel="Clear it"
          onConfirm={() => void clearHistory()}
          onCancel={() => setConfirmClear(false)}
        />
      )}
    </div>
  );
}

/** The daily goal. Either half of it satisfies the day, so both are editable. */
function GoalEditor({
  goal,
  onSave,
}: {
  goal: { problems: number; minutes: number };
  onSave: (problems: number, minutes: number) => void;
}) {
  const [problems, setProblems] = useState(String(goal.problems));
  const [minutes, setMinutes] = useState(String(goal.minutes));
  const clamp = (raw: string) => Math.max(0, Math.min(999, Math.round(Number(raw) || 0)));
  return (
    <div className="train-goal-edit">
      <label>
        {t("problems")}
        <input
          type="number"
          min={0}
          value={problems}
          onChange={(e) => setProblems(e.target.value)}
        />
      </label>
      <label>
        {t("minutes")}
        <input
          type="number"
          min={0}
          value={minutes}
          onChange={(e) => setMinutes(e.target.value)}
        />
      </label>
      <button className="primary" onClick={() => onSave(clamp(problems), clamp(minutes))}>
        {t("Save")}
      </button>
      <span className="train-goal-note">{t("Either half satisfies the day.")}</span>
    </div>
  );
}

function Summary({
  pane,
  onAgain,
  onClose,
}: {
  pane: { exercise: Exercise; metrics: Metrics; durationMs: number };
  onAgain: () => void;
  onClose: () => void;
}) {
  const { exercise, metrics, durationMs } = pane;
  return (
    <div className="train-summary">
      <h2>{exercise.title}</h2>
      <div className="train-cards">
        <div className="train-card">
          <span className="train-card-value">{metrics.wpm}</span>
          <span className="train-card-label">{t("wpm")}</span>
        </div>
        <div className="train-card">
          <span className="train-card-value">{formatAccuracy(metrics.accuracy)}</span>
          <span className="train-card-label">{t("accuracy")}</span>
        </div>
        <div className="train-card">
          <span className="train-card-value">{formatDuration(durationMs)}</span>
          <span className="train-card-label">{t("elapsed")}</span>
        </div>
        <div className="train-card">
          <span className="train-card-value">{metrics.typedChars}</span>
          <span className="train-card-label">{t("characters")}</span>
          <span className="train-card-note">
            {t("{count} mistyped", { count: metrics.errors })}
          </span>
        </div>
      </div>
      <p className="train-summary-note">
        {metrics.passed ? t("Recorded as solved.") : t("Recorded as an attempt.")}
        {metrics.testRuns > 0 && ` ${t("{count} test runs", { count: metrics.testRuns })}`}
        {metrics.hintsUsed > 0 && ` ${t("{count} hints used", { count: metrics.hintsUsed })}`}
      </p>
      <div className="row">
        <button className="primary" onClick={onAgain}>{t("Practise it again")}</button>
        <button onClick={onClose}>{t("Back to the dashboard")}</button>
      </div>
      <details className="train-reveal">
        <summary>{t("Show the reference solution")}</summary>
        <CodeBlock code={exercise.solution} language={exercise.language} />
      </details>
    </div>
  );
}

function LessonPane({
  lesson,
  problems,
  onPractise,
}: {
  lesson: Lesson;
  problems: ProblemSummary[];
  onPractise: (p: ProblemSummary) => void;
}) {
  const drills = problems.filter((p) => lesson.practice.includes(p.id));
  const code = Object.entries(lesson.code);
  const [shown, setShown] = useState(code[0]?.[0] ?? "");
  const body = code.find(([lang]) => lang === shown)?.[1];

  return (
    <div className="train-lesson">
      <h2>{lesson.title}</h2>
      <p className="train-lesson-summary">{lesson.summary}</p>
      {lesson.complexity && (
        <div className="train-complexity">
          {lesson.complexity.time && (
            <span>
              {t("time")}: {lesson.complexity.time.best ?? "—"} / {lesson.complexity.time.average ?? "—"} /{" "}
              {lesson.complexity.time.worst ?? "—"}
            </span>
          )}
          {lesson.complexity.space && <span>{t("space")}: {lesson.complexity.space}</span>}
          {lesson.complexity.note && <span className="train-complexity-note">{lesson.complexity.note}</span>}
        </div>
      )}
      {lesson.sections.map((section) => (
        <section key={section.id} className="train-lesson-section">
          <h3>{section.heading}</h3>
          <div
            className="markdown-body"
            dangerouslySetInnerHTML={{ __html: markdownToHtml(section.body) }}
          />
        </section>
      ))}
      {code.length > 0 && (
        <section className="train-lesson-section">
          <h3>{t("Reference implementation")}</h3>
          <div className="train-code-tabs">
            {code.map(([lang]) => (
              <button
                key={lang}
                className={lang === shown ? "active" : ""}
                onClick={() => setShown(lang)}
              >
                {LANGUAGE_LABELS[lang as keyof typeof LANGUAGE_LABELS] ?? lang}
              </button>
            ))}
          </div>
          <CodeBlock code={body ?? ""} language={shown} />
        </section>
      )}
      {drills.length > 0 && (
        <section className="train-lesson-section">
          <h3>{t("Drill it")}</h3>
          <div className="row">
            {drills.map((problem) => (
              <button key={problem.id} onClick={() => onPractise(problem)}>
                {problem.title}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function StartPicker({
  problem,
  settings,
  onStart,
  onDelete,
  onCancel,
}: {
  problem: ProblemSummary;
  settings: Settings;
  onStart: (language: string, mode: Mode) => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const languages = problem.languages;
  const [language, setLanguage] = useState(
    languages.includes(settings.language) ? settings.language : (languages[0] ?? "typescript"),
  );
  const ready = MODES.filter((m) => m.ready);
  const [mode, setMode] = useState<Mode>(
    ready.some((m) => m.id === settings.mode) ? settings.mode : ready[0].id,
  );

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onCancel();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal train-start" onClick={(e) => e.stopPropagation()}>
        <h2>{problem.title}</h2>
        <label>{t("Language")}</label>
        <div className="train-choice">
          {languages.map((id) => (
            <button
              key={id}
              className={id === language ? "active" : ""}
              onClick={() => setLanguage(id)}
            >
              {LANGUAGE_LABELS[id]}
            </button>
          ))}
        </div>
        <label>{t("Mode")}</label>
        <div className="train-choice">
          {MODES.map((m) => (
            <button
              key={m.id}
              className={m.id === mode ? "active" : ""}
              disabled={!m.ready}
              onClick={() => setMode(m.id)}
              title={t(m.blurb)}
            >
              {t(m.label)}
            </button>
          ))}
        </div>
        <p className="modal-hint">{t(MODES.find((m) => m.id === mode)?.blurb ?? "")}</p>
        <div className="row right">
          {problem.source !== "builtin" && (
            <button className="danger train-start-delete" onClick={onDelete}>
              {t("Delete")}
            </button>
          )}
          <button onClick={onCancel}>{t("Cancel")}</button>
          <button className="primary" onClick={() => onStart(language, mode)} autoFocus>
            {t("Start")}
          </button>
        </div>
      </div>
    </div>
  );
}

/** The briefs, grouped into system design and architecture. */
function DesignList({
  designs,
  categories,
  filter,
  onOpen,
  onDelete,
}: {
  designs: DesignSummary[];
  categories: CategoryInfo[];
  filter: string;
  onOpen: (id: string) => void;
  onDelete: (brief: DesignSummary) => void;
}) {
  const needle = filter.trim().toLowerCase();
  const groups = useMemo(() => {
    const byCategory = new Map<string, DesignSummary[]>();
    for (const brief of designs) {
      if (
        needle &&
        !brief.title.toLowerCase().includes(needle) &&
        !brief.topics.some((topic) => topic.toLowerCase().includes(needle))
      ) {
        continue;
      }
      const list = byCategory.get(brief.category) ?? [];
      list.push(brief);
      byCategory.set(brief.category, list);
    }
    const order = [...categories.map((c) => c.id), ...byCategory.keys()];
    return [...new Set(order)]
      .filter((id) => byCategory.has(id))
      .map((id) => ({
        id,
        info: categories.find((c) => c.id === id),
        briefs: byCategory.get(id) ?? [],
      }));
  }, [designs, categories, needle]);

  return (
    <div className="train-list">
      {groups.map((group) => (
        <div key={group.id} className="train-group">
          <div className="train-group-head" title={group.info?.description}>
            <span className="train-group-label">{group.info?.label ?? t("Other")}</span>
            <span className="train-group-count">{group.briefs.length}</span>
          </div>
          {group.briefs.map((brief) => (
            <div key={brief.id} className="train-brief-row">
              <button
                className="train-problem"
                onClick={() => onOpen(brief.id)}
                title={brief.topics.join(", ")}
              >
                <span className={`train-badge ${brief.difficulty}`}>
                  {DIFFICULTY_BADGE[brief.difficulty]}
                </span>
                <span className="train-problem-title">{brief.title}</span>
                {brief.progress && (
                  <span className={`design-chip ${scoreBand(brief.progress.bestScore)}`}>
                    {brief.progress.bestScore}
                  </span>
                )}
              </button>
              {brief.source !== "builtin" && (
                <button
                  className="train-start-delete"
                  title={t("Delete it")}
                  onClick={() => onDelete(brief)}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      ))}
      {groups.length === 0 && (
        <div className="train-empty">
          {designs.length === 0 ? t("Loading…") : t("Nothing matches.")}
        </div>
      )}
    </div>
  );
}

function DesignSummaryPane({
  pane,
  onAgain,
  onClose,
}: {
  pane: { task: DesignTask; grade: Grade; revisions: number; durationMs: number };
  onAgain: () => void;
  onClose: () => void;
}) {
  const { task, grade, revisions, durationMs } = pane;
  const covered = grade.items.filter((i) => i.verdict === "covered").length;
  return (
    <div className="train-summary">
      <h2>{task.title}</h2>
      <div className="train-cards">
        <div className="train-card">
          <span className={`train-card-value ${scoreBand(grade.score)}`}>{grade.score}</span>
          <span className="train-card-label">{t("score")}</span>
        </div>
        <div className="train-card">
          <span className="train-card-value">
            {covered}/{grade.items.length}
          </span>
          <span className="train-card-label">{t("points covered")}</span>
        </div>
        <div className="train-card">
          <span className="train-card-value">{formatDuration(durationMs)}</span>
          <span className="train-card-label">{t("time")}</span>
        </div>
        <div className="train-card">
          <span className="train-card-value">{revisions}</span>
          <span className="train-card-label">{t("gradings")}</span>
        </div>
      </div>
      {grade.summary && <p className="design-summary">{grade.summary}</p>}
      <div className="row">
        <button className="primary" onClick={onAgain}>
          {t("Again")}
        </button>
        <button onClick={onClose}>{t("Done")}</button>
      </div>
    </div>
  );
}
