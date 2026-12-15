// Undo history of a text being edited. The webview's own is not enough: on
// Linux no key reaches it, and on macOS one step takes back everything typed
// in a row. Pure, so it can be tested in node.

import type { Edit } from "./notesFormat.js";

interface Step {
  at: number;
  removed: string;
  inserted: string;
  /** Typed (not pasted, nor made by a button), so the next key can join it. */
  typing: boolean;
  time: number;
}

export interface TextHistory {
  /** The text the steps apply to. Any other text voids them. */
  text: string;
  past: Step[];
  future: Step[];
}

export interface StepOptions {
  /** Caret after the edit: says which of two equal letters is the new one. */
  caret?: number;
  typing?: boolean;
  /** A dead key or an input method is still choosing the characters. */
  composing?: boolean;
  now?: number;
}

const MAX_STEPS = 1000;
const PAUSE_MS = 1000;

export function newHistory(text = ""): TextHistory {
  return { text, past: [], future: [] };
}

function diff(prev: string, next: string, caret = next.length): Pick<Step, "at" | "removed" | "inserted"> {
  const shorter = Math.min(prev.length, next.length);
  const maxTail = caret < next.length ? Math.min(shorter, next.length - caret) : 0;
  let tail = 0;
  while (tail < maxTail && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  let at = 0;
  while (at < shorter - tail && prev[at] === next[at]) at++;
  // Without a caret to go by, or with more in common after it.
  while (tail < shorter - at && prev[prev.length - 1 - tail] === next[next.length - 1 - tail]) tail++;
  return { at, removed: prev.slice(at, prev.length - tail), inserted: next.slice(at, next.length - tail) };
}

/** Joins `step` to `last` when both are the same word being typed or erased. */
function join(last: Step, step: Step, composing: boolean): boolean {
  if (!last.typing || !step.typing) return false;
  const end = last.at + last.inserted.length;
  const onTail = step.at >= last.at && step.at + step.removed.length === end;
  // é arrives as ´ and then é in its place.
  const accent = step.removed.length === 1 && step.inserted.length === 1;
  if (step.removed && onTail && (composing || accent)) {
    last.inserted = last.inserted.slice(0, step.at - last.at) + step.inserted;
    last.time = step.time;
    return true;
  }
  if (step.time - last.time > PAUSE_MS) return false;
  if (!step.removed) {
    if (step.at !== end || step.inserted.length > 2 || (!last.inserted && last.removed)) return false;
    if (/\n/.test(last.inserted + step.inserted)) return false;
    if (/\s$/.test(last.inserted) && /^\S/.test(step.inserted)) return false;
    last.inserted += step.inserted;
  } else {
    if (step.inserted || last.inserted || !last.removed || step.removed.length > 2) return false;
    const space = /^\s/.test(step.removed);
    if (step.at + step.removed.length === last.at) {
      if (space && /^\S/.test(last.removed)) return false;
      last.at = step.at;
      last.removed = step.removed + last.removed;
    } else if (step.at === last.at) {
      if (space && /\S$/.test(last.removed)) return false;
      last.removed += step.removed;
    } else return false;
  }
  last.time = step.time;
  return true;
}

/** Notes down that the text went from `prev` to `next`. */
export function recordEdit(h: TextHistory, prev: string, next: string, opts: StepOptions = {}) {
  if (prev === next) return;
  if (h.text !== prev) h.past = [];
  h.text = next;
  h.future = [];
  const step: Step = { ...diff(prev, next, opts.caret), typing: opts.typing ?? false, time: opts.now ?? Date.now() };
  const last = h.past[h.past.length - 1];
  if (last && join(last, step, opts.composing ?? false)) return;
  h.past.push(step);
  if (h.past.length > MAX_STEPS) h.past.shift();
}

/** Takes back the last step of `text`; null when there is none. */
export function undoEdit(h: TextHistory, text: string): Edit | null {
  if (h.text !== text) return null;
  for (let step = h.past.pop(); step; step = h.past.pop()) {
    // Left by a composition that was cancelled.
    if (step.removed === step.inserted) continue;
    h.future.push(step);
    h.text = text.slice(0, step.at) + step.removed + text.slice(step.at + step.inserted.length);
    const caret = step.at + step.removed.length;
    return { value: h.text, start: caret, end: caret };
  }
  return null;
}

/** Makes again the last step taken back. */
export function redoEdit(h: TextHistory, text: string): Edit | null {
  if (h.text !== text) return null;
  const step = h.future.pop();
  if (!step) return null;
  // What is typed from here on is a step of its own.
  step.typing = false;
  h.past.push(step);
  h.text = text.slice(0, step.at) + step.inserted + text.slice(step.at + step.removed.length);
  const caret = step.at + step.inserted.length;
  return { value: h.text, start: caret, end: caret };
}
