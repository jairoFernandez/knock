import { useEffect, useMemo, useRef, useState } from "react";
import { markdownToHtml } from "../notesMarkdown";
import { t } from "../i18n";
import * as api from "./api";
import { countWords, draftKey, readyToGrade, scoreBand } from "./designAnswer";
import { DIFFICULTY_BADGE, type Coverage, type DesignTask, type Grade } from "./types";

interface Props {
  task: DesignTask;
  locale?: string;
  onFinish: (result: {
    grade: Grade;
    revisions: number;
    revealed: boolean;
    words: number;
    durationMs: number;
  }) => void;
  onExit: () => void;
}

const VERDICT_MARK: Record<Coverage, string> = {
  covered: "✓",
  partial: "~",
  missing: "✗",
};

/**
 * Work a design brief: the situation on the left, your answer in the middle,
 * and the rubric judged point by point once you ask for it.
 *
 * There is no test runner here and no ghost text. The only feedback is the
 * grade, which is why the rubric is visible from the start — the exercise is to
 * answer those points, not to guess which ones exist.
 */
export function DesignView({ task, locale, onFinish, onExit }: Props) {
  const [answer, setAnswer] = useState(() => localStorage.getItem(draftKey(task.id)) ?? "");
  const [grade, setGrade] = useState<Grade | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reference, setReference] = useState<string | null>(null);
  const [revisions, setRevisions] = useState(0);
  const startedAt = useRef(Date.now());
  const words = useMemo(() => countWords(answer), [answer]);

  useEffect(() => {
    localStorage.setItem(draftKey(task.id), answer);
  }, [task.id, answer]);

  async function evaluate() {
    if (pending || !readyToGrade(answer)) return;
    setPending(true);
    setError(null);
    try {
      const result = await api.evaluateDesign(task.id, answer, locale);
      setGrade(result);
      setRevisions((n) => n + 1);
    } catch (e) {
      setError(String(e));
    } finally {
      setPending(false);
    }
  }

  async function reveal() {
    try {
      setReference(await api.designReference(task.id));
    } catch (e) {
      setError(String(e));
    }
  }

  function file() {
    if (!grade) return;
    localStorage.removeItem(draftKey(task.id));
    onFinish({
      grade,
      revisions,
      revealed: reference !== null,
      words,
      durationMs: Date.now() - startedAt.current,
    });
  }

  return (
    <div className="design">
      <div className="design-brief">
        <div className="design-head">
          <span className={`train-badge ${task.difficulty}`}>{DIFFICULTY_BADGE[task.difficulty]}</span>
          <h3>{task.title}</h3>
          <button className="train-inline-btn" onClick={onExit}>
            {t("back")}
          </button>
        </div>
        <div
          className="note-rendered"
          dangerouslySetInnerHTML={{ __html: markdownToHtml(task.scenario) }}
        />
        <h4>{t("Requirements")}</h4>
        <ul className="design-list">
          {task.requirements.map((r, i) => (
            <li key={i}>{r}</li>
          ))}
        </ul>
        <h4>{t("Constraints")}</h4>
        <ul className="design-list">
          {task.constraints.map((c, i) => (
            <li key={i}>{c}</li>
          ))}
        </ul>
        {reference && (
          <div className="design-reference">
            <h4>{t("What a strong answer covers")}</h4>
            <div
              className="note-rendered"
              dangerouslySetInnerHTML={{ __html: markdownToHtml(reference) }}
            />
          </div>
        )}
      </div>

      <div className="design-answer">
        <div className="design-answer-head">
          <span className="design-words">{t("{count} words", { count: words })}</span>
          {revisions > 0 && (
            <span className="design-words">{t("{count} graded", { count: revisions })}</span>
          )}
          <button className="train-inline-btn" onClick={() => void reveal()} disabled={!!reference}>
            {t("Show the notes")}
          </button>
          <button
            className="primary"
            disabled={pending || !readyToGrade(answer)}
            onClick={() => void evaluate()}
          >
            {pending ? t("grading…") : t("Evaluate")}
          </button>
          <button className="train-inline-btn" disabled={!grade} onClick={file}>
            {t("File this attempt")}
          </button>
        </div>
        <textarea
          className="design-editor"
          value={answer}
          placeholder={t(
            "Write your design: the API, the data model, the read and write paths, what breaks first and what you would do about it. Cmd/Ctrl+Enter to have it judged.",
          )}
          spellCheck={false}
          onChange={(e) => setAnswer(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void evaluate();
            }
          }}
        />
        {error && <div className="train-error">{error}</div>}
      </div>

      <div className="design-rubric">
        <div className="design-rubric-head">
          <h4>{t("Judged on")}</h4>
          {grade && (
            <span className={`design-score ${scoreBand(grade.score)}`}>{grade.score}</span>
          )}
        </div>
        {grade?.summary && <p className="design-summary">{grade.summary}</p>}
        <ul className="design-points">
          {task.rubric.map((item) => {
            const verdict = grade?.items.find((v) => v.id === item.id);
            return (
              <li key={item.id} className={verdict ? `verdict-${verdict.verdict}` : undefined}>
                <div className="design-point-head">
                  {verdict && <span className="design-mark">{VERDICT_MARK[verdict.verdict]}</span>}
                  <strong>{item.title}</strong>
                </div>
                <p className="design-point-detail">{item.detail}</p>
                {verdict?.comment && <p className="design-point-comment">{verdict.comment}</p>}
              </li>
            );
          })}
        </ul>
        {grade && grade.gaps.length > 0 && (
          <>
            <h4>{t("Missing")}</h4>
            <ul className="design-list">
              {grade.gaps.map((g, i) => (
                <li key={i}>{g}</li>
              ))}
            </ul>
          </>
        )}
        {grade && grade.questions.length > 0 && (
          <>
            <h4>{t("What you would be asked next")}</h4>
            <ul className="design-list">
              {grade.questions.map((q, i) => (
                <li key={i}>{q}</li>
              ))}
            </ul>
          </>
        )}
      </div>
    </div>
  );
}
