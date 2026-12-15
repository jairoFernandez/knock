import type { ReactNode } from "react";
import { t } from "./i18n";
import {
  cycleHeading,
  insertBlock,
  insertCodeBlock,
  insertLink,
  newTable,
  toggleLinePrefix,
  toggleWrap,
  type Edit,
} from "./notesFormat";

/** Puts `edit` into the textarea as one undoable change (only the span that
 *  differs is replaced) and selects what it says. */
export function applyEdit(ta: HTMLTextAreaElement, edit: Edit, onChange: (value: string) => void) {
  const old = ta.value;
  let a = 0;
  while (a < old.length && a < edit.value.length && old[a] === edit.value[a]) a++;
  let b = 0;
  while (
    b < old.length - a &&
    b < edit.value.length - a &&
    old[old.length - 1 - b] === edit.value[edit.value.length - 1 - b]
  )
    b++;
  const insert = edit.value.slice(a, edit.value.length - b);
  ta.focus();
  ta.setSelectionRange(a, old.length - b);
  const done = insert
    ? document.execCommand("insertText", false, insert)
    : a === old.length - b || document.execCommand("delete");
  if (!done || ta.value !== edit.value) ta.value = edit.value;
  ta.setSelectionRange(edit.start, edit.end);
  onChange(ta.value);
}

const BULLET = /^(\s*)[-*+] (?!\[[ xX]\] )/;
const NUMBERED = /^(\s*)\d+[.)] /;
const TASK = /^(\s*)[-*+] \[[ xX]\] /;
const QUOTE = /^(\s*)> /;

export type ToolbarAction =
  | "heading"
  | "bold"
  | "italic"
  | "strike"
  | "code"
  | "link"
  | "quote"
  | "bullets"
  | "numbers"
  | "tasks"
  | "codeBlock"
  | "table";

/** The edit an action makes on `value` with that selection. */
export function actionEdit(action: ToolbarAction, value: string, start: number, end: number): Edit {
  switch (action) {
    case "heading":
      return cycleHeading(value, start);
    case "bold":
      return toggleWrap(value, start, end, "**");
    case "italic":
      return toggleWrap(value, start, end, "_");
    case "strike":
      return toggleWrap(value, start, end, "~~");
    case "code":
      return toggleWrap(value, start, end, "`");
    case "link":
      return insertLink(value, start, end);
    case "quote":
      return toggleLinePrefix(value, start, end, () => "> ", QUOTE);
    case "bullets":
      return toggleLinePrefix(value, start, end, () => "- ", BULLET);
    case "numbers":
      return toggleLinePrefix(value, start, end, (i) => `${i + 1}. `, NUMBERED);
    case "tasks":
      return toggleLinePrefix(value, start, end, () => "- [ ] ", TASK);
    case "codeBlock":
      return insertCodeBlock(value, start, end);
    case "table": {
      const { text, select } = newTable([t("Column {n}", { n: 1 }), t("Column {n}", { n: 2 }), t("Column {n}", { n: 3 })], 2);
      return insertBlock(value, end, text, select);
    }
  }
}

const icon = (d: ReactNode) => (
  <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {d}
  </svg>
);

export const IS_MAC = typeof navigator !== "undefined" && /Mac/i.test(navigator.platform);
const key = (k: string) => (IS_MAC ? `⌘${k}` : `Ctrl+${k}`);

interface Button {
  action: ToolbarAction;
  label: string;
  shortcut?: string;
  content: ReactNode;
}

function groups(): Button[][] {
  return [
    [
      { action: "heading", label: t("Heading (cycles # ## ###)"), content: <span className="note-tb-text">H</span> },
      { action: "bold", label: t("Bold"), shortcut: key("B"), content: <span className="note-tb-text bold">B</span> },
      { action: "italic", label: t("Italic"), shortcut: key("I"), content: <span className="note-tb-text italic">I</span> },
      { action: "strike", label: t("Strikethrough"), content: <span className="note-tb-text strike">S</span> },
      {
        action: "code",
        label: t("Inline code"),
        shortcut: key("E"),
        content: icon(<path d="M6 4.5 2.5 8 6 11.5M10 4.5 13.5 8 10 11.5" />),
      },
      {
        action: "link",
        label: t("Link"),
        shortcut: key("K"),
        content: icon(
          <>
            <path d="M6.8 9.2a2.6 2.6 0 0 0 3.7 0l2.3-2.3a2.6 2.6 0 0 0-3.7-3.7l-.8.8" />
            <path d="M9.2 6.8a2.6 2.6 0 0 0-3.7 0L3.2 9.1a2.6 2.6 0 0 0 3.7 3.7l.8-.8" />
          </>,
        ),
      },
    ],
    [
      {
        action: "bullets",
        label: t("Bulleted list"),
        content: icon(
          <>
            <path d="M6 4h7.5M6 8h7.5M6 12h7.5" />
            <circle cx="3" cy="4" r=".6" fill="currentColor" />
            <circle cx="3" cy="8" r=".6" fill="currentColor" />
            <circle cx="3" cy="12" r=".6" fill="currentColor" />
          </>,
        ),
      },
      {
        action: "numbers",
        label: t("Numbered list"),
        content: icon(
          <>
            <path d="M6.5 4h7M6.5 8h7M6.5 12h7" />
            <path d="M2.4 3.2 3.2 2.8v3M2.3 9.2c.2-.6 1.8-.7 1.8.2 0 .6-1.8 1.4-1.8 1.9h1.9" strokeWidth="1" />
          </>,
        ),
      },
      {
        action: "tasks",
        label: t("Checklist"),
        content: icon(
          <>
            <rect x="2" y="2.8" width="4" height="4" rx="1" />
            <path d="m2.9 4.8.8.8 1.5-1.6M8.5 4.8h5M8.5 11.2h5" />
            <rect x="2" y="9.2" width="4" height="4" rx="1" />
          </>,
        ),
      },
      { action: "quote", label: t("Quote"), content: icon(<path d="M3 3.5v9M6 5h7.5M6 8h7.5M6 11h5" />) },
      {
        action: "codeBlock",
        label: t("Code block"),
        content: icon(
          <>
            <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.6" />
            <path d="m5.5 6.5-1.6 1.6 1.6 1.6M10.5 6.5l1.6 1.6-1.6 1.6" />
          </>,
        ),
      },
      {
        action: "table",
        label: t("Table (Tab moves between cells, Enter adds a row)"),
        content: icon(
          <>
            <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.4" />
            <path d="M1.8 6.2h12.4M1.8 9.8h12.4M6 6.2v7.3M10 6.2v7.3" />
          </>,
        ),
      },
    ],
  ];
}

const IMAGE_ICON = icon(
  <>
    <rect x="1.8" y="2.5" width="12.4" height="11" rx="1.6" />
    <circle cx="5.6" cy="6.2" r="1.2" />
    <path d="m2.2 12 3.6-3.4 2.6 2.3 2.2-1.9 3.4 3" />
  </>,
);

export function NoteToolbar({
  onAction,
  onImage,
  imageDisabled,
}: {
  onAction: (action: ToolbarAction) => void;
  onImage: () => void;
  /** Why images can't be added, if they can't. */
  imageDisabled?: string;
}) {
  return (
    <div className="note-toolbar" role="toolbar" aria-label={t("Formatting")}>
      {groups().map((group, i) => (
        <div className="note-tb-group" key={i}>
          {group.map((b) => (
            <button
              key={b.action}
              type="button"
              className="note-tb-btn"
              title={b.shortcut ? `${b.label} (${b.shortcut})` : b.label}
              aria-label={b.label}
              // Keeps the focus and the selection in the editor.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onAction(b.action)}
            >
              {b.content}
            </button>
          ))}
        </div>
      ))}
      <div className="note-tb-group">
        <button
          type="button"
          className="note-tb-btn"
          title={imageDisabled ?? t("Image: pick a file, or paste or drop one into the note")}
          aria-label={t("Image")}
          disabled={!!imageDisabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onImage}
        >
          {IMAGE_ICON}
        </button>
      </div>
    </div>
  );
}
