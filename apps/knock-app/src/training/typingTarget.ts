// The rules of typing-target practice, with no React and no DOM in them.
//
// The surface is a controlled textarea: knock owns every keystroke before it
// reaches the buffer, so the guard is a pure decision — given the solution, how
// much of it is confirmed typed, and what the user just pressed, what happens?
// code-trainer had to fight VS Code's auto-indent for this; here the buffer is
// simply whatever we say it is.

/** What a keystroke does to the session. */
export type Verdict =
  /** Accept `insert` (one or more characters of the solution) and advance. */
  | { kind: "accept"; insert: string; advance: number }
  /** Refuse it. `expected` is what the target wanted, for the hint. */
  | { kind: "reject"; expected: string; accuracy: boolean }
  /** The solution is fully transcribed. */
  | { kind: "complete" }
  /** Not a typing key: let the component deal with it. */
  | { kind: "ignore" };

export function isWhitespace(s: string): boolean {
  return s.length > 0 && /^\s+$/.test(s);
}

/** The character the target expects next, or null when it is exhausted. */
export function expectedChar(solution: string, offset: number): string | null {
  return offset < solution.length ? solution[offset] : null;
}

/**
 * How many characters of the whitespace run at `from` one keystroke consumes.
 *
 * A newline takes the indentation that follows it with it: that is what
 * pressing Enter produces in a real editor, and making the user type eight
 * spaces by hand would measure their patience, not their recall.
 */
export function whitespaceRun(text: string, from: number): number {
  if (from >= text.length) return 0;
  let i = from;
  if (text[i] === "\n") {
    i++;
    while (i < text.length && (text[i] === " " || text[i] === "\t")) i++;
    return i - from;
  }
  while (i < text.length && /\s/.test(text[i]) && text[i] !== "\n") i++;
  return Math.max(1, i - from);
}

/**
 * Judge one keystroke. `key` is the character the user typed — Enter and Tab
 * arrive as "\n" and "\t".
 */
export function judge(solution: string, offset: number, key: string): Verdict {
  if (key.length === 0) return { kind: "ignore" };
  const want = expectedChar(solution, offset);
  if (want === null) return { kind: "complete" };

  // Any whitespace keystroke satisfies a whitespace run. Pressing Enter where
  // the solution wants a space is still progress, and distinguishing them
  // would fail people for the editor's own indentation.
  if (isWhitespace(want) && isWhitespace(key)) {
    const advance = whitespaceRun(solution, offset);
    return {
      kind: "accept",
      insert: solution.slice(offset, offset + advance),
      advance,
    };
  }

  if (key !== want) {
    return { kind: "reject", expected: want, accuracy: true };
  }

  return { kind: "accept", insert: want, advance: 1 };
}

/**
 * How much of the target `typed` still satisfies: the length of the longest
 * common prefix.
 *
 * Deleting is a legitimate correction, so rather than counting deleted
 * characters — which goes wrong the moment a selection, a word-delete or an
 * undo is involved — the offset is re-derived from whatever survived.
 */
export function syncedOffset(solution: string, typed: string): number {
  let i = 0;
  while (i < typed.length && i < solution.length && typed[i] === solution[i]) i++;
  return i;
}

/** The printable name of a character, for "expected ⏎" style hints. */
export function displayChar(ch: string): string {
  if (ch === "\n") return "⏎";
  if (ch === "\t") return "⇥";
  if (ch === " ") return "␣";
  return ch;
}

/** Zero-based line and column of `offset` within `text`. */
export function caretAt(text: string, offset: number): { line: number; column: number } {
  const before = text.slice(0, offset);
  const lines = before.split("\n");
  return { line: lines.length - 1, column: lines[lines.length - 1].length };
}

/**
 * How far through the solution the session is, 0–1. Measured in characters
 * because that is what the user types; lines would jump unevenly.
 */
export function progress(solution: string, offset: number): number {
  if (solution.length === 0) return 1;
  return Math.min(1, offset / solution.length);
}
