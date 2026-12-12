// When assisted mode may offer a continuation, and what accepting it does.
//
// Kept away from React so the rules can be tested: everything here is a
// decision about text and a caret, and the timing is the component's problem.

import type { Mode } from "./types.js";

/** How long the typing has to stop before the model is asked. */
export const IDLE_MS = 900;

/** Least characters on the line before a continuation is worth asking for. */
export const MIN_PREFIX = 3;

/**
 * Whether to ask for a continuation at all.
 *
 * Only in assisted mode, only with something on the line to continue from, and
 * only with the caret at the very end of the buffer: the suggestion is drawn
 * after the text, so ghosting from the middle would show it in the wrong place.
 */
export function shouldSuggest(mode: Mode, code: string, caret: number): boolean {
  if (mode !== "assisted") return false;
  if (caret !== code.length) return false;
  const line = code.slice(code.lastIndexOf("\n") + 1);
  return line.trim().length >= MIN_PREFIX;
}

/**
 * A suggestion is stale as soon as the text it was asked about changes. The
 * model takes seconds, and the user has almost certainly typed on.
 */
export function isStale(askedAbout: string, code: string): boolean {
  return askedAbout !== code;
}

/** Accepting puts the suggestion in, then a newline: it completes a line. */
export function accept(code: string, suggestion: string): { next: string; caret: number } {
  const next = `${code}${suggestion}\n`;
  return { next, caret: next.length };
}

/**
 * Don't offer what is already there. A model handed the last 2000 characters
 * routinely echoes the line it was given.
 */
export function isRedundant(code: string, suggestion: string): boolean {
  const trimmed = suggestion.trim();
  if (!trimmed) return true;
  const line = code.slice(code.lastIndexOf("\n") + 1);
  return line.trim() === trimmed || line.trimEnd().endsWith(trimmed);
}
