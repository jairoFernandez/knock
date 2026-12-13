import { useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { t } from "../i18n";
import * as api from "./api";
import {
  DIFFICULTY_BADGE,
  GENERATE_EVENT,
  LANGUAGE_LABELS,
  type CategoryInfo,
  type Difficulty,
  type GenerateProgress,
  type GenerateReport,
  type Language,
  type LlmConfig,
  type LlmStatus,
  type Overview,
  type PatternInfo,
  type Settings,
} from "./types";

interface Props {
  data: Overview;
  categories: CategoryInfo[];
  onData: (next: Overview) => void;
  onLessonsChanged: () => void;
  onOpenLesson: (id: string) => void;
  /** The two design categories, and a way back to the brief once it exists. */
  designCategories: CategoryInfo[];
  onDesignsChanged: () => void;
  onOpenDesign: (id: string) => void;
}

const DIFFICULTIES: Difficulty[] = ["easy", "medium", "hard"];
const COUNTS = [1, 3, 5, 10];

/**
 * Where the model is configured and put to work: new problems, and lessons.
 *
 * Nothing generated is saved until its tests have been run — against the
 * reference solution, which must pass, and against the starter, which must
 * fail. That is why a run takes minutes and reports what it is doing: it is
 * waiting on a model and then on a test runner, twice per language.
 */
export function StudioPane({
  data,
  categories,
  onData,
  onLessonsChanged,
  onOpenLesson,
  designCategories,
  onDesignsChanged,
  onOpenDesign,
}: Props) {
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [log, setLog] = useState<GenerateProgress[]>([]);
  const [report, setReport] = useState<GenerateReport | null>(null);
  const [busy, setBusy] = useState<"problems" | "lesson" | "brief" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Problem form.
  const [pattern, setPattern] = useState(data.patterns[0]?.id ?? "");
  const [difficulty, setDifficulty] = useState<Difficulty>("medium");
  const [languages, setLanguages] = useState<Language[]>([data.settings.language]);
  const [count, setCount] = useState(1);
  const [statement, setStatement] = useState("");

  // Lesson form.
  const [topic, setTopic] = useState("");
  const [category, setCategory] = useState("");
  const [lessonSaved, setLessonSaved] = useState<{ id: string; title: string } | null>(null);

  // Design brief form.
  const [briefTopic, setBriefTopic] = useState("");
  const [briefCategory, setBriefCategory] = useState("system-design");
  const [briefDifficulty, setBriefDifficulty] = useState<Difficulty>("medium");
  const [briefSaved, setBriefSaved] = useState<{ id: string; title: string } | null>(null);

  useEffect(() => {
    if (!category && categories.length) setCategory(categories[0].id);
  }, [categories, category]);

  const check = async () => {
    setChecking(true);
    try {
      setStatus(await api.llmStatus());
    } catch (e) {
      setError(String(e));
    } finally {
      setChecking(false);
    }
  };

  useEffect(() => {
    void check();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Progress for both kinds of run arrives on one event.
  useEffect(() => {
    const unlisten = listen<GenerateProgress>(GENERATE_EVENT, (event) => {
      setLog((prev) => [...prev.slice(-40), event.payload]);
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, []);

  function toggleLanguage(id: Language) {
    setLanguages((prev) =>
      prev.includes(id) ? prev.filter((l) => l !== id) : [...prev, id],
    );
  }

  async function generate() {
    if (busy || languages.length === 0) return;
    setBusy("problems");
    setLog([]);
    setReport(null);
    setError(null);
    try {
      const got = await api.generateProblems({
        pattern: statement.trim() ? null : pattern || null,
        difficulty,
        languages,
        count,
        fromPrompt: statement.trim() || null,
      });
      setReport(got);
      // Saved problems belong in the catalogue on the left straight away.
      if (got.saved.length) onData(await api.overview());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function writeLesson() {
    if (busy || !topic.trim()) return;
    setBusy("lesson");
    setLog([]);
    setReport(null);
    setError(null);
    setLessonSaved(null);
    try {
      const lesson = await api.generateLesson({ topic, category, pattern: pattern || null });
      setLessonSaved({ id: lesson.id, title: lesson.title });
      onLessonsChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  async function writeBrief() {
    if (busy || !briefTopic.trim()) return;
    setBusy("brief");
    setLog([]);
    setReport(null);
    setError(null);
    setBriefSaved(null);
    try {
      const brief = (await api.generateDesign({
        topic: briefTopic,
        category: briefCategory,
        difficulty: briefDifficulty,
      })) as { id: string; title: string };
      setBriefSaved({ id: brief.id, title: brief.title });
      onDesignsChanged();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="train-studio">
      <div className="train-dash-head">
        <h2>{t("Studio")}</h2>
        <button onClick={() => void check()} disabled={checking}>
          {checking ? t("checking…") : t("Check the model")}
        </button>
      </div>

      <ModelSettings
        settings={data.settings}
        status={status}
        onSaved={(next) => {
          onData({ ...data, settings: next });
          void check();
        }}
        onError={setError}
      />

      {error && (
        <div className="train-error" onClick={() => setError(null)}>
          {error}
        </div>
      )}

      <section className="train-studio-block">
        <h3>{t("Generate problems")}</h3>
        <p className="train-studio-note">
          {t("Every problem's tests are run before it is kept: they must pass against the reference solution and fail against the starter. A model that writes a plausible but wrong exercise is turned away rather than saved.")}
        </p>

        <label>{t("Pattern")}</label>
        <select
          value={pattern}
          disabled={!!statement.trim()}
          onChange={(e) => setPattern(e.target.value)}
        >
          {data.patterns.map((p: PatternInfo) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>

        <label>{t("Difficulty")}</label>
        <div className="train-choice">
          {DIFFICULTIES.map((d) => (
            <button
              key={d}
              className={d === difficulty ? "active" : ""}
              onClick={() => setDifficulty(d)}
            >
              <span className={`train-badge ${d}`}>{DIFFICULTY_BADGE[d]}</span> {t(d)}
            </button>
          ))}
        </div>

        <label>{t("Languages")}</label>
        <div className="train-choice">
          {(Object.keys(LANGUAGE_LABELS) as Language[]).map((id) => (
            <button
              key={id}
              className={languages.includes(id) ? "active" : ""}
              onClick={() => toggleLanguage(id)}
            >
              {LANGUAGE_LABELS[id]}
            </button>
          ))}
        </div>

        <label>{t("How many")}</label>
        <div className="train-choice">
          {COUNTS.map((n) => (
            <button key={n} className={n === count ? "active" : ""} onClick={() => setCount(n)}>
              {n}
            </button>
          ))}
        </div>

        <label>{t("Or a statement of your own")}</label>
        <textarea
          className="train-studio-statement"
          rows={3}
          value={statement}
          placeholder={t("Leave this empty to let the model invent the problem.")}
          onChange={(e) => setStatement(e.target.value)}
        />

        <div className="row">
          <button
            className="primary"
            disabled={!!busy || languages.length === 0 || !status?.ok}
            onClick={() => void generate()}
            title={status?.ok ? undefined : t("No model is reachable yet.")}
          >
            {busy === "problems" ? t("generating…") : t("Generate")}
          </button>
          {languages.length === 0 && (
            <span className="train-studio-warn">{t("Pick at least one language.")}</span>
          )}
        </div>
      </section>

      <section className="train-studio-block">
        <h3>{t("Write a lesson")}</h3>
        <p className="train-studio-note">
          {t("Prose and a reference implementation per language, added to the Learn list.")}
        </p>
        <label>{t("Topic")}</label>
        <input
          value={topic}
          placeholder={t("e.g. Kadane's algorithm, Floyd's cycle detection, KMP")}
          onChange={(e) => setTopic(e.target.value)}
        />
        <label>{t("Category")}</label>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {categories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
        <div className="row">
          <button
            className="primary"
            disabled={!!busy || !topic.trim() || !status?.ok}
            onClick={() => void writeLesson()}
          >
            {busy === "lesson" ? t("writing…") : t("Write it")}
          </button>
          {lessonSaved && (
            <button className="train-inline-btn" onClick={() => onOpenLesson(lessonSaved.id)}>
              {t("Open \"{title}\"", { title: lessonSaved.title })}
            </button>
          )}
        </div>
      </section>

      <section className="train-studio-block">
        <h3>{t("Write a design brief")}</h3>
        <p className="train-studio-note">
          {t("A scenario with a rubric, added to the Design list. It takes a while: the brief is graded against its own rubric before it is kept, so a rubric that would pass hand-waving is thrown away.")}
        </p>
        <label>{t("Subject")}</label>
        <input
          value={briefTopic}
          placeholder={t("e.g. a notification service, splitting a shared database, choosing a cache")}
          onChange={(e) => setBriefTopic(e.target.value)}
        />
        <label>{t("Category")}</label>
        <select value={briefCategory} onChange={(e) => setBriefCategory(e.target.value)}>
          {designCategories.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>
        <label>{t("Difficulty")}</label>
        <select
          value={briefDifficulty}
          onChange={(e) => setBriefDifficulty(e.target.value as Difficulty)}
        >
          <option value="easy">{t("Easy")}</option>
          <option value="medium">{t("Medium")}</option>
          <option value="hard">{t("Hard")}</option>
        </select>
        <div className="row">
          <button
            className="primary"
            disabled={!!busy || !briefTopic.trim() || !status?.ok}
            onClick={() => void writeBrief()}
          >
            {busy === "brief" ? t("writing…") : t("Write it")}
          </button>
          {briefSaved && (
            <button className="train-inline-btn" onClick={() => onOpenDesign(briefSaved.id)}>
              {t("Open \"{title}\"", { title: briefSaved.title })}
            </button>
          )}
        </div>
      </section>

      {(log.length > 0 || report) && (
        <section className="train-studio-block">
          <h3>{t("What happened")}</h3>
          <ol className="train-studio-log">
            {log.map((entry, i) => (
              <li key={i} className={`stage-${entry.stage}`}>
                <span className="train-studio-step">
                  {entry.total > 1 ? `${entry.index}/${entry.total} · ` : ""}
                  {t(stageLabel(entry.stage))}
                  {entry.attempt > 1 ? ` (${t("attempt")} ${entry.attempt})` : ""}
                </span>
                <span className="train-studio-detail">{entry.detail}</span>
              </li>
            ))}
          </ol>
          {report && (
            <div className="train-studio-report">
              {report.saved.length > 0 ? (
                <ul>
                  {report.saved.map((p) => (
                    <li key={p.id}>
                      ✓ {p.title} — {p.languages.map((l) => LANGUAGE_LABELS[l]).join(", ")}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="train-studio-warn">{report.cause || t("Nothing was saved.")}</p>
              )}
              {report.rejected.length > 0 && (
                <details>
                  <summary>
                    {t("{count} rejected", { count: report.rejected.length })}
                  </summary>
                  <pre className="practice-run-output">{report.rejected.join("\n\n")}</pre>
                </details>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

function stageLabel(stage: GenerateProgress["stage"]): string {
  switch (stage) {
    case "asking":
      return "asking the model";
    case "repairing":
      return "fixing what came back";
    case "verifying":
      return "running the tests";
    case "saved":
      return "saved";
    case "rejected":
      return "rejected";
  }
}

/**
 * Where the model lives. Ollama by default, because it needs no key and runs
 * on the user's own machine; any OpenAI-compatible endpoint otherwise.
 */
function ModelSettings({
  settings,
  status,
  onSaved,
  onError,
}: {
  settings: Settings;
  status: LlmStatus | null;
  onSaved: (next: Settings) => void;
  onError: (message: string) => void;
}) {
  const [config, setConfig] = useState<LlmConfig>(settings.llm);
  const [key, setKey] = useState("");
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);
  const dirty = JSON.stringify(config) !== JSON.stringify(settings.llm);

  // Collapsed once the endpoint answers: it is settings, not the task.
  useEffect(() => {
    if (status && !status.ok) setOpen(true);
  }, [status]);

  async function save() {
    setSaving(true);
    try {
      const next = await api.saveLlm(config);
      if (key.trim()) {
        await api.saveLlmKey(key.trim());
        setKey("");
      }
      onSaved(next);
    } catch (e) {
      onError(String(e));
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="train-studio-block train-studio-model">
      <div className="train-studio-model-head">
        <span className={`coach-status${status?.ok ? " ok" : " off"}`}>
          {status?.ok ? status.model : t("not reachable")}
        </span>
        <span className="train-studio-url">{status?.url ?? config.baseUrl}</span>
        <button className="train-inline-btn" onClick={() => setOpen((v) => !v)}>
          {open ? t("hide settings") : t("model settings")}
        </button>
      </div>
      {status?.warning && <p className="train-studio-warn">{status.warning}</p>}
      {status?.error && <p className="train-studio-warn">{status.error}</p>}

      {open && (
        <div className="train-studio-model-form">
          <label>{t("Provider")}</label>
          <div className="train-choice">
            <button
              className={config.provider === "ollama" ? "active" : ""}
              onClick={() => setConfig({ ...config, provider: "ollama", baseUrl: "" })}
            >
              Ollama
            </button>
            <button
              className={config.provider === "openai" ? "active" : ""}
              onClick={() => setConfig({ ...config, provider: "openai", baseUrl: "" })}
            >
              {t("OpenAI-compatible")}
            </button>
          </div>

          <label>{t("Endpoint")}</label>
          <input
            value={config.baseUrl}
            placeholder={
              config.provider === "ollama"
                ? "http://localhost:11434"
                : "https://api.openai.com/v1"
            }
            onChange={(e) => setConfig({ ...config, baseUrl: e.target.value })}
          />

          <label>{t("Model")}</label>
          {status?.models.length ? (
            <select
              value={config.model}
              onChange={(e) => setConfig({ ...config, model: e.target.value })}
            >
              <option value="">{t("whatever is installed")}</option>
              {status.models.map((m) => (
                <option key={m.name} value={m.name}>
                  {m.name}
                </option>
              ))}
            </select>
          ) : (
            <input
              value={config.model}
              placeholder="qwen2.5-coder:7b"
              onChange={(e) => setConfig({ ...config, model: e.target.value })}
            />
          )}

          {config.provider === "openai" && (
            <>
              <label>{t("API key")}</label>
              <input
                type="password"
                value={key}
                placeholder={status?.hasKey ? t("a key is stored") : t("sk-…")}
                onChange={(e) => setKey(e.target.value)}
              />
              <p className="train-studio-note">
                {t("The key is written to a file of its own, readable only by you, and never read back out to this window.")}
                {status?.hasKey && (
                  <>
                    {" "}
                    <button
                      className="train-inline-btn"
                      onClick={() => void api.saveLlmKey("").then(() => onSaved(settings))}
                    >
                      {t("remove it")}
                    </button>
                  </>
                )}
              </p>
            </>
          )}

          <div className="row">
            <button
              className="primary"
              disabled={saving || (!dirty && !key.trim())}
              onClick={() => void save()}
            >
              {saving ? t("saving…") : t("Save")}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
