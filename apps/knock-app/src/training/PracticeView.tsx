import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { CodeBlock } from "./CodeBlock";
import { CodeInput } from "./CodeInput";
import { highlight, splitHighlighted } from "./highlight";
import { markdownToHtml } from "../notesMarkdown";
import { t } from "../i18n";
import {
  activeDelta,
  emptyMetrics,
  formatAccuracy,
  formatDuration,
  markPassed,
  recordBlocked,
  recordError,
  recordHint,
  recordTyped,
  type Metrics,
} from "./metrics";
import { displayChar, judge, progress, syncedOffset } from "./typingTarget";
import { DIFFICULTY_BADGE, LANGUAGE_LABELS, type Exercise, type Mode } from "./types";

interface Props {
  exercise: Exercise;
  mode: Mode;
  onFinish: (result: { metrics: Metrics; startedAt: number; durationMs: number }) => void;
  onExit: () => void;
}

/**
 * The practice surface.
 *
 * In `typing-target` every keystroke is judged before it reaches the buffer, so
 * the buffer is always a prefix of the solution and the ghost text is simply
 * what is left of it. That is why there is no textarea here: a controlled
 * element would still let the browser insert, autocorrect and compose text we
 * did not approve, and recovering from that is what made this hard in an
 * editor we did not own.
 *
 * In `blind` there is nothing to judge — the point is recall — so a plain
 * textarea is the honest surface. Paste stays blocked in both.
 */
export function PracticeView({ exercise, mode, onFinish, onExit }: Props) {
  const gated = mode === "typing-target";
  const [typed, setTyped] = useState("");
  const [metrics, setMetrics] = useState<Metrics>(emptyMetrics);
  const [startedAt] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);
  const [rejected, setRejected] = useState<string | null>(null);
  const [hintShown, setHintShown] = useState(false);
  const [solutionShown, setSolutionShown] = useState(false);
  const lastKeyAt = useRef<number | null>(null);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const rejectTimer = useRef<number | undefined>(undefined);

  const solution = exercise.solution;
  const offset = typed.length;
  const done = gated && offset >= solution.length;
  const percent = Math.round(progress(solution, offset) * 100);

  useEffect(() => {
    (gated ? surfaceRef.current : areaRef.current)?.focus();
  }, [gated]);

  // The clock is wall time, not typing time: the session's own duration is what
  // the history stores, while WPM uses `activeMs`.
  useEffect(() => {
    const id = setInterval(() => setElapsed(Date.now() - startedAt), 500);
    return () => clearInterval(id);
  }, [startedAt]);

  useEffect(() => () => window.clearTimeout(rejectTimer.current), []);

  const flashRejected = useCallback((expected: string) => {
    setRejected(expected);
    window.clearTimeout(rejectTimer.current);
    rejectTimer.current = window.setTimeout(() => setRejected(null), 600);
  }, []);

  /** One keystroke through the guard. */
  const press = useCallback(
    (key: string) => {
      const at = Date.now();
      const delta = activeDelta(lastKeyAt.current, at);
      lastKeyAt.current = at;
      const verdict = judge(solution, typed.length, key);
      switch (verdict.kind) {
        case "accept":
          setTyped((prev) => prev + verdict.insert);
          // One keystroke, whatever it consumed: an Enter that swallowed six
          // spaces of indentation is one press, and counting the indentation
          // as typed characters would inflate WPM on every nested block.
          setMetrics((m) => recordTyped(m, 1, delta));
          setRejected(null);
          break;
        case "reject":
          setMetrics((m) => recordError(m, delta));
          flashRejected(verdict.expected);
          break;
        case "complete":
          setMetrics((m) => recordBlocked(m));
          break;
        case "ignore":
          break;
      }
    },
    [flashRejected, solution, typed.length],
  );

  function onGatedKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === "Backspace") {
      e.preventDefault();
      setTyped((prev) => prev.slice(0, -1));
      setRejected(null);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      press("\n");
      return;
    }
    if (e.key === "Tab") {
      e.preventDefault();
      press("\t");
      return;
    }
    // Arrows, Home, F-keys and the like are not typing: let them pass rather
    // than counting them as mistakes.
    if (e.key.length !== 1) return;
    e.preventDefault();
    press(e.key);
  }

  function onFreeChange(next: string) {
    const added = next.length - typed.length;
    const at = Date.now();
    const delta = activeDelta(lastKeyAt.current, at);
    lastKeyAt.current = at;
    setTyped(next);
    if (added > 0) setMetrics((m) => recordTyped(m, added, delta));
  }

  function onFreeKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Tab") return;
    // A trainer that moves focus on Tab is unusable for Python.
    e.preventDefault();
    const area = e.currentTarget;
    const at = area.selectionStart;
    const next = `${typed.slice(0, at)}  ${typed.slice(area.selectionEnd)}`;
    setTyped(next);
    setMetrics((m) => recordTyped(m, 2, activeDelta(lastKeyAt.current, Date.now())));
    requestAnimationFrame(() => area.setSelectionRange(at + 2, at + 2));
  }

  function blockPaste(e: React.ClipboardEvent) {
    // The whole point is that you type it.
    e.preventDefault();
    setMetrics((m) => recordBlocked(m));
    flashRejected(t("paste"));
  }

  const promptHtml = useMemo(
    () => markdownToHtml(exercise.prompt),
    [exercise.prompt],
  );

  // Highlight the solution once, as the whole valid program it is, and cut the
  // result at the caret: highlighting the two halves separately would colour a
  // prefix full of unterminated strings and a suffix with no context.
  const highlighted = useMemo(
    () => highlight(solution, exercise.language),
    [solution, exercise.language],
  );
  const [typedHtml, ghostHtml] = useMemo(() => {
    const [head, tail] = splitHighlighted(highlighted, offset);
    return [DOMPurify.sanitize(head), DOMPurify.sanitize(tail)];
  }, [highlighted, offset]);

  function finish(passed: boolean) {
    const final = passed ? markPassed(metrics) : metrics;
    onFinish({
      metrics: final,
      startedAt,
      durationMs: Date.now() - startedAt,
    });
  }

  return (
    <div className="practice">
      <div className="practice-head">
        <div className="practice-title">
          <span className={`train-badge ${exercise.difficulty}`}>
            {DIFFICULTY_BADGE[exercise.difficulty]}
          </span>
          <h2>{exercise.title}</h2>
          <span className="practice-lang">{LANGUAGE_LABELS[exercise.language]}</span>
          <span className="practice-mode">{t(modeLabel(mode))}</span>
        </div>
        <div className="practice-live">
          <span title={t("Words per minute over the time you were actually typing")}>
            <b>{metrics.wpm}</b> {t("wpm")}
          </span>
          <span title={t("Correct keystrokes over total keystrokes")}>
            <b>{formatAccuracy(metrics.accuracy)}</b> {t("accuracy")}
          </span>
          <span><b>{formatDuration(elapsed)}</b></span>
          {gated && <span><b>{percent}%</b></span>}
        </div>
        <div className="practice-actions">
          {exercise.hint && !hintShown && (
            <button
              onClick={() => {
                setHintShown(true);
                setMetrics((m) => recordHint(m));
              }}
              title={t("Costs a point on the record for this session")}
            >
              {t("Hint")}
            </button>
          )}
          {!gated && (
            <button
              onClick={() => {
                setSolutionShown((v) => !v);
                if (!solutionShown) setMetrics((m) => recordHint(m));
              }}
            >
              {solutionShown ? t("Hide solution") : t("Reveal solution")}
            </button>
          )}
          <button className="primary" onClick={() => finish(done)}>
            {t("Finish")}
          </button>
          <button onClick={onExit}>{t("Discard")}</button>
        </div>
      </div>

      {gated && (
        <div className="practice-progress">
          <div className="practice-progress-fill" style={{ width: `${percent}%` }} />
        </div>
      )}

      <div className="practice-body">
        <div className="practice-statement">
          {mode === "blind" ? (
            <p className="practice-blind-note">
              {t("Blind mode: the statement is hidden on purpose. Write it from memory.")}
            </p>
          ) : (
            <div
              className="note-rendered"
              dangerouslySetInnerHTML={{ __html: promptHtml }}
            />
          )}
          {hintShown && exercise.hint && (
            <div className="practice-hint">
              <strong>{t("Hint")}:</strong>{" "}
              <span dangerouslySetInnerHTML={{ __html: markdownToHtml(exercise.hint) }} />
            </div>
          )}
          {solutionShown && <CodeBlock code={solution} language={exercise.language} />}
          {exercise.topics.length > 0 && (
            <div className="practice-topics">
              {exercise.topics.map((topic) => (
                <span key={topic} className="train-topic">{topic}</span>
              ))}
            </div>
          )}
        </div>

        <div className="practice-editor">
          {gated ? (
            <div
              ref={surfaceRef}
              className={`practice-surface${rejected ? " rejected" : ""}${done ? " complete" : ""}`}
              tabIndex={0}
              role="textbox"
              aria-multiline="true"
              aria-label={t("Type the solution")}
              onKeyDown={onGatedKeyDown}
              onPaste={blockPaste}
            >
              <pre className="hljs">
                <code>
                  <span
                    className="practice-typed"
                    dangerouslySetInnerHTML={{ __html: typedHtml }}
                  />
                  <span className="practice-caret" />
                  <span
                    className="practice-ghost"
                    dangerouslySetInnerHTML={{ __html: ghostHtml }}
                  />
                </code>
              </pre>
            </div>
          ) : (
            <CodeInput
              areaRef={areaRef}
              value={typed}
              language={exercise.language}
              placeholder={t("Write the implementation…")}
              onChange={onFreeChange}
              onKeyDown={onFreeKeyDown}
              onPaste={blockPaste}
            />
          )}
          <div className="practice-foot">
            {done ? (
              <span className="practice-done">
                {t("Transcribed — finish to record the session.")}
              </span>
            ) : rejected ? (
              <span className="practice-rejected">
                {rejected === t("paste")
                  ? t("Paste is disabled during practice — type it out.")
                  : t("Expected {char}", { char: displayChar(rejected) })}
              </span>
            ) : (
              <span className="practice-tip">
                {gated
                  ? t("Only the next character of the solution goes through. Backspace corrects.")
                  : t("Nothing is checked as you type. Paste is blocked.")}
              </span>
            )}
            {!gated && (
              <span className="practice-selfcheck">
                {t("Did you solve it?")}{" "}
                <button onClick={() => finish(true)}>{t("Yes")}</button>
                <button onClick={() => finish(false)}>{t("Not yet")}</button>
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function modeLabel(mode: Mode): string {
  switch (mode) {
    case "typing-target":
      return "typing target";
    case "assisted":
      return "assisted";
    case "tdd":
      return "TDD";
    case "blind":
      return "blind";
  }
}

/** Exported for the tests: the buffer can only ever be a prefix of the target. */
export function assertPrefix(solution: string, typed: string): boolean {
  return syncedOffset(solution, typed) === typed.length;
}
