// Live session counters: keystrokes in, WPM and accuracy out.
//
// Pure and immutable so the numbers can be tested without a keyboard, and so
// the component can keep them in React state without a mutable store.

export interface Metrics {
  typedChars: number;
  errors: number;
  blocked: number;
  hintsUsed: number;
  activeMs: number;
  wpm: number;
  accuracy: number;
  testRuns: number;
  passed: boolean;
}

/**
 * A gap longer than this is not typing time. Keeps WPM honest when you stop to
 * think — or walk away — in the middle of an exercise.
 */
export const IDLE_CUTOFF_MS = 3_000;

/** Typing-test convention: a word is five characters. */
const CHARS_PER_WORD = 5;

export function emptyMetrics(): Metrics {
  return {
    typedChars: 0,
    errors: 0,
    blocked: 0,
    hintsUsed: 0,
    activeMs: 0,
    wpm: 0,
    accuracy: 1,
    testRuns: 0,
    passed: false,
  };
}

/** Everything derived from the counters, recomputed together so no consumer
 *  can see a WPM that disagrees with the characters behind it. */
function derive(m: Metrics): Metrics {
  const minutes = m.activeMs / 60_000;
  const attempts = m.typedChars + m.errors;
  return {
    ...m,
    wpm: minutes > 0 ? Math.round(m.typedChars / CHARS_PER_WORD / minutes) : 0,
    accuracy: attempts > 0 ? m.typedChars / attempts : 1,
  };
}

/**
 * The elapsed time one keystroke adds. The first keystroke of a session has no
 * predecessor to measure against, and a gap over the cutoff counts as nothing.
 */
export function activeDelta(previousAt: number | null, at: number): number {
  if (previousAt === null || previousAt <= 0) return 0;
  const delta = at - previousAt;
  return delta > 0 && delta <= IDLE_CUTOFF_MS ? delta : 0;
}

/** Characters accepted into the buffer. */
export function recordTyped(m: Metrics, chars: number, activeMs: number): Metrics {
  return derive({
    ...m,
    typedChars: m.typedChars + chars,
    activeMs: m.activeMs + activeMs,
  });
}

/** A wrong keystroke. Counts against accuracy. */
export function recordError(m: Metrics, activeMs: number): Metrics {
  return derive({
    ...m,
    errors: m.errors + 1,
    blocked: m.blocked + 1,
    activeMs: m.activeMs + activeMs,
  });
}

/**
 * A keystroke the guard refused that is not the user's mistake — a paste, or
 * typing past the end of a finished target. Blocked but not an accuracy error:
 * penalising it twice would make accuracy a measure of how often you reached
 * for the clipboard.
 */
export function recordBlocked(m: Metrics): Metrics {
  return derive({ ...m, blocked: m.blocked + 1 });
}

/** A hint or a solution reveal the user asked for. */
export function recordHint(m: Metrics): Metrics {
  return derive({ ...m, hintsUsed: m.hintsUsed + 1 });
}

export function markPassed(m: Metrics): Metrics {
  return derive({ ...m, passed: true });
}

/**
 * A test run. Counted whether it passed or not — how many runs it took is part
 * of the record — and a pass is never taken back by a later failure: the
 * exercise was solved, and what happens after is experimentation.
 */
export function recordTestRun(m: Metrics, passed: boolean): Metrics {
  return derive({ ...m, testRuns: m.testRuns + 1, passed: m.passed || passed });
}

/** `12.3` style WPM is noise; whole words per minute is what people compare. */
export function formatAccuracy(accuracy: number): string {
  return `${Math.round(accuracy * 100)}%`;
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}
