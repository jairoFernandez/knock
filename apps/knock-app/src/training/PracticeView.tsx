import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import DOMPurify from "dompurify";
import { CodeBlock } from "./CodeBlock";
import { CodeInput } from "./CodeInput";
import { CoachPane } from "./CoachPane";
import { highlight, splitHighlighted } from "./highlight";
import { markdownToHtml } from "../notesMarkdown";
import { t } from "../i18n";
import * as api from "./api";
import {
  activeDelta,
  emptyMetrics,
  formatAccuracy,
  formatDuration,
  markPassed,
  recordBlocked,
  recordError,
  recordHint,
  recordTestRun,
  recordTyped,
  type Metrics,
} from "./metrics";
import { accept, IDLE_MS, isRedundant, isStale, shouldSuggest } from "./suggestion";
import { displayChar, judge, progress, syncedOffset } from "./typingTarget";
import {
  DIFFICULTY_BADGE,
  LANGUAGE_LABELS,
  type Exercise,
  type Mode,
  type TestRun,
  type Toolchain,
} from "./types";

interface Props {
  exercise: Exercise;
  mode: Mode;
  /** The locale the coach answers in. */
  locale?: string;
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
 * In `blind`, `tdd` and `assisted` there is nothing to judge — the point is
 * recall, passing the tests, or writing it with help — so a real editor is the
 * honest surface. Paste stays blocked in every mode: the whole idea is that you
 * type it.
 */
export function PracticeView({ exercise, mode, locale, onFinish, onExit }: Props) {
  const gated = mode === "typing-target";
  // TDD and assisted start from the scaffold the exercise ships: the tests are
  // the statement, and an empty buffer would hide the signature they call.
  const [typed, setTyped] = useState(
    mode === "tdd" || mode === "assisted" ? exercise.starter : "",
  );
  const [metrics, setMetrics] = useState<Metrics>(emptyMetrics);
  const [startedAt] = useState(() => Date.now());
  const [elapsed, setElapsed] = useState(0);
  const [rejected, setRejected] = useState<string | null>(null);
  const [hintShown, setHintShown] = useState(false);
  const [solutionShown, setSolutionShown] = useState(false);
  const [testsShown, setTestsShown] = useState(mode === "tdd");
  const [run, setRun] = useState<TestRun | null>(null);
  const [runningTests, setRunningTests] = useState(false);
  const [tool, setTool] = useState<Toolchain | null>(null);
  const [ghost, setGhost] = useState<string | null>(null);
  const [coachOpen, setCoachOpen] = useState(false);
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

  // Ask once whether the tests can run at all, so the button can say why not
  // instead of failing when it is pressed.
  useEffect(() => {
    let cancelled = false;
    api.toolchain(exercise.language).then(
      (got) => {
        if (!cancelled) setTool(got);
      },
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [exercise.language]);

  // Assisted mode asks the model for the next line once the typing stops. The
  // delay is long on purpose: a suggestion that races ahead of fluent typing is
  // noise, and every request costs seconds of a local model's time.
  useEffect(() => {
    if (mode !== "assisted") return;
    setGhost(null);
    const askedAbout = typed;
    const timer = window.setTimeout(() => {
      const caret = areaRef.current?.selectionStart ?? askedAbout.length;
      if (!shouldSuggest(mode, askedAbout, caret)) return;
      void api
        .suggest(
          {
            problemId: exercise.problemId,
            language: exercise.language,
            locale: exercise.locale,
          },
          askedAbout,
        )
        .then((got) => {
          // The user has almost certainly typed on while the model thought.
          if (!got || isStale(askedAbout, areaRef.current?.value ?? askedAbout)) return;
          if (isRedundant(askedAbout, got)) return;
          setGhost(got);
        })
        .catch(() => undefined);
    }, IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [mode, typed, exercise.problemId, exercise.language, exercise.locale]);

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
    if (ghost && e.key === "Escape") {
      e.preventDefault();
      setGhost(null);
      return;
    }
    if (ghost && e.key === "Tab") {
      // Taking the model's line is help, and help is counted: the record says
      // how much of the session was yours.
      e.preventDefault();
      const area = e.currentTarget;
      const { next, caret } = accept(typed, ghost);
      setTyped(next);
      setGhost(null);
      setMetrics((m) => recordHint(m));
      requestAnimationFrame(() => area.setSelectionRange(caret, caret));
      return;
    }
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

  const runTests = useCallback(async () => {
    if (runningTests) return;
    setRunningTests(true);
    try {
      const result = await api.runTests(
        exercise.problemId,
        exercise.language,
        typed,
        exercise.locale,
      );
      setRun(result);
      setMetrics((m) => recordTestRun(m, result.passed));
    } catch (e) {
      setRun({
        passed: false,
        output: String(e),
        durationMs: 0,
        exitCode: null,
        command: "",
        timedOut: false,
        dir: "",
      });
    } finally {
      setRunningTests(false);
    }
  }, [exercise.language, exercise.locale, exercise.problemId, runningTests, typed]);

  // Cmd/Ctrl+Enter runs the tests from anywhere in the view, including from
  // inside the editor, where Enter itself is a newline.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        void runTests();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [runTests]);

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
    const final = passed || metrics.passed ? markPassed(metrics) : metrics;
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
          <button
            onClick={() => void runTests()}
            disabled={runningTests || tool?.available === false}
            title={
              tool?.available === false
                ? `${t(tool.hint)}${tool.detail ? `\n\n${tool.detail}` : ""}`
                : t("Run the exercise's tests (Cmd/Ctrl+Enter)")
            }
          >
            {runningTests ? t("running tests…") : t("Run tests")}
          </button>
          <button
            className={coachOpen ? "active" : ""}
            onClick={() => setCoachOpen((v) => !v)}
            title={t("The coach can see the statement, the solution and what you have written")}
          >
            {t("Coach")}
          </button>
          <button className="primary" onClick={() => finish(done || metrics.passed)}>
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
          {mode === "tdd" && (
            <p className="practice-tdd-note">
              {t("Test-first: the tests below are the specification. Make them pass.")}
            </p>
          )}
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
          <div className="practice-tests">
            <button className="train-inline-btn" onClick={() => setTestsShown((v) => !v)}>
              {testsShown ? t("Hide the tests") : t("Show the tests")}
            </button>
            {testsShown && (
              <CodeBlock code={exercise.tests} language={exercise.language} />
            )}
          </div>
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
              ghost={mode === "assisted" ? ghost : null}
              placeholder={t("Write the implementation…")}
              onChange={onFreeChange}
              onKeyDown={onFreeKeyDown}
              onPaste={blockPaste}
            />
          )}
          {run && (
            <div className={`practice-run${run.passed ? " passed" : " failed"}`}>
              <div className="practice-run-head">
                <span>
                  {run.passed
                    ? t("tests passed")
                    : run.timedOut
                      ? t("tests timed out")
                      : t("tests failed")}
                </span>
                <span className="practice-run-meta">
                  {formatDuration(run.durationMs)}
                  {run.command && ` · ${run.command}`}
                </span>
                <button className="train-inline-btn" onClick={() => setRun(null)}>
                  {t("close")}
                </button>
              </div>
              {run.output && <pre className="practice-run-output">{run.output}</pre>}
            </div>
          )}
          {tool?.available === false && (
            <div className="practice-run failed">
              <div className="practice-run-head">
                <span>{t("The tests cannot run here")}</span>
              </div>
              <pre className="practice-run-output">
                {t(tool.hint)}
                {tool.detail ? `\n\n${tool.detail}` : ""}
              </pre>
            </div>
          )}
          {mode === "assisted" && (
            <div className="practice-assist-note">
              {ghost
                ? t("Tab takes the suggestion, Escape dismisses it.")
                : t("Pause for a moment and the model offers the next line.")}
            </div>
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
                  : mode === "tdd"
                    ? t("Run the tests as often as you like: Cmd/Ctrl+Enter.")
                    : t("Nothing is checked as you type. Paste is blocked.")}
              </span>
            )}
            {/* The tests are the honest signal; the self-check is only for a
                machine that cannot run them. */}
            {!gated && tool?.available === false && (
              <span className="practice-selfcheck">
                {t("Did you solve it?")}{" "}
                <button onClick={() => finish(true)}>{t("Yes")}</button>
                <button onClick={() => finish(false)}>{t("Not yet")}</button>
              </span>
            )}
          </div>
        </div>

        {coachOpen && (
          <div className="practice-coach">
            <CoachPane
              context={{
                problemId: exercise.problemId,
                language: exercise.language,
                code: typed,
                locale: locale ?? exercise.locale,
              }}
              subject={exercise.title}
              onClose={() => setCoachOpen(false)}
            />
          </div>
        )}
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
