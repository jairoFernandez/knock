// DOM side of the markdown editors: undo keys and selecting whole paragraphs.

import { caretPosition } from "./caretPosition";
import { paragraphAt, type Edit } from "./notesFormat";
import type { StepOptions } from "./textHistory";

export type HistoryStep = "undo" | "redo";

/** Ctrl/⌘+Z undoes; with Shift, or Ctrl+Y, it makes it again. */
export function historyKey(e: KeyboardEvent): HistoryStep | null {
  if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return null;
  const key = e.key.toLowerCase();
  if (key === "z") return e.shiftKey ? "redo" : "undo";
  return key === "y" && e.ctrlKey && !e.shiftKey ? "redo" : null;
}

/** The Edit menu's Undo and Redo, which come without a key. */
export function historyInput(e: InputEvent): HistoryStep | null {
  return e.inputType === "historyUndo" ? "undo" : e.inputType === "historyRedo" ? "redo" : null;
}

/** What the history needs to know of a change made in the editor itself. */
export function typedEdit(e: React.ChangeEvent<HTMLTextAreaElement>): StepOptions {
  const { inputType, isComposing } = e.nativeEvent as InputEvent;
  return {
    typing: !/^(insertFromPaste|insertFromDrop|deleteByCut|deleteByDrag)$/.test(inputType),
    composing: isComposing,
    caret: e.target.selectionStart,
  };
}

/** Puts the text of an undo in the editor, with its caret in sight. */
export function showEdit(ta: HTMLTextAreaElement, edit: Edit) {
  const top = ta.scrollTop;
  ta.value = edit.value;
  ta.setSelectionRange(edit.start, edit.end);
  ta.scrollTop = top;
  const caret = caretPosition(ta, edit.end);
  if (caret.top < 0 || caret.bottom > ta.clientHeight) ta.scrollTop += caret.top - ta.clientHeight / 3;
}

export const isTextField = (el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement =>
  el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && !/^(checkbox|radio|button|color|range)$/.test(el.type));

/** WebKitGTK binds no key to undo: it leaves it to the application. */
export function bindNativeUndo() {
  if (!/linux/i.test(navigator.platform || navigator.userAgent)) return;
  window.addEventListener("keydown", (e) => {
    const step = historyKey(e);
    if (!step || e.defaultPrevented || !isTextField(e.target)) return;
    if (e.target.classList.contains("xterm-helper-textarea")) return;
    e.preventDefault();
    document.execCommand(step);
  });
}

const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, pre, td, th, dt, dd";

let clicks = 0;

/** Consecutive clicks on the same spot. Chromium stops counting at three. */
function countClicks(e: React.MouseEvent): number {
  clicks = e.detail < 2 ? 1 : Math.max(e.detail, clicks + 1);
  return clicks;
}

/** From the word the double click took to its line as it is seen, wrapped. */
function selectLine(selection: Selection) {
  selection.modify("move", "backward", "character");
  selection.modify("move", "backward", "lineboundary");
  selection.modify("extend", "forward", "lineboundary");
}

/** onMouseDown of a preview: a double click takes the word, as always, a third
 *  one its line and a fourth the whole paragraph, item, cell or code block. */
export function selectBlock(e: React.MouseEvent<HTMLElement>) {
  if (e.button !== 0 || e.shiftKey) return;
  const count = countClicks(e);
  if (count < 3) return;
  const target = e.target as HTMLElement;
  if (target.closest("a, button, input, .note-secret")) return;
  const block = target.closest(BLOCKS);
  const selection = window.getSelection();
  if (!selection || !block || !e.currentTarget.contains(block)) return;
  e.preventDefault();
  if (count === 3) {
    selectLine(selection);
  } else {
    const range = document.createRange();
    range.selectNodeContents(block);
    const nested = Array.from(block.children).find((c) => /^[UO]L$/.test(c.tagName));
    if (nested) range.setEndBefore(nested);
    selection.removeAllRanges();
    selection.addRange(range);
  }
  for (let n = selection.toString().match(/\s*$/)![0].length; n > 0; n--) selection.modify("extend", "backward", "character");
}

/** onMouseDown of an editor: the same steps, where the paragraph may be
 *  written in several lines. */
export function selectParagraph(e: React.MouseEvent<HTMLTextAreaElement>) {
  if (e.button !== 0 || e.shiftKey) return;
  const count = countClicks(e);
  if (count < 3) return;
  const ta = e.currentTarget;
  const selection = window.getSelection();
  if (count === 3 && selection) selectLine(selection);
  const [start, end] = count === 3 ? [ta.selectionStart, ta.selectionEnd] : paragraphAt(ta.value, ta.selectionStart);
  e.preventDefault();
  const text = ta.value.slice(start, end).trimEnd();
  if (text) ta.setSelectionRange(start, start + text.length);
}
