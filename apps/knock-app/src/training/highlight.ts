// Syntax highlighting for the trainer, including the one case a markdown
// renderer cannot do: code split in two at the caret.
//
// The naive approach — highlight what is typed, highlight what is left — gives
// the wrong colours on both halves: a prefix ends in unterminated strings and
// unopened blocks, and the suffix is highlighted with no idea what it is
// inside. So the whole solution is highlighted once, as the single correct
// piece of code it is, and the resulting HTML is then cut at the offset, with
// every tag that was open at the cut closed and reopened.

// The `.js` extension is what the NodeNext test build needs; vite is happy
// with it either way.
import { highlightCode } from "../notesMarkdown.js";

/** The languages the trainer can show, mapped to highlight.js ids. */
const LANGUAGE_ALIASES: Record<string, string> = {
  typescript: "typescript",
  javascript: "javascript",
  python: "python",
  java: "java",
  go: "go",
  rust: "rust",
  ts: "typescript",
  js: "javascript",
  py: "python",
};

export function hljsLanguage(language: string): string {
  return LANGUAGE_ALIASES[language.toLowerCase()] ?? language.toLowerCase();
}

/** Highlighted HTML for a whole snippet. */
export function highlight(code: string, language: string): string {
  return highlightCode(code, hljsLanguage(language));
}

/**
 * The plain-text length of `html`: an entity is the one character it stands
 * for, and tags count for nothing. This is the unit offsets are measured in,
 * because it is what the user typed.
 */
export function textLength(html: string): number {
  let length = 0;
  for (const token of walk(html)) {
    if (token.kind === "text") length += token.chars;
  }
  return length;
}

interface Token {
  kind: "open" | "close" | "text";
  raw: string;
  /** Plain-text characters this token stands for; zero for a tag. */
  chars: number;
}

/**
 * Split highlighted `html` into the first `offset` characters and the rest.
 *
 * Tags open at the cut are closed in the head and reopened in the tail, so each
 * half is valid HTML on its own and neither loses its colour. A cut inside an
 * entity is not a cut: `&amp;` is one character, so it goes whole to one side.
 */
export function splitHighlighted(html: string, offset: number): [string, string] {
  if (offset <= 0) return ["", html];
  let head = "";
  let tail = "";
  let seen = 0;
  const open: string[] = [];
  let done = false;

  for (const token of walk(html)) {
    if (done) {
      tail += token.raw;
      continue;
    }
    if (token.kind === "open") {
      open.push(token.raw);
      head += token.raw;
      continue;
    }
    if (token.kind === "close") {
      open.pop();
      head += token.raw;
      continue;
    }
    if (seen + token.chars <= offset) {
      seen += token.chars;
      head += token.raw;
      if (seen === offset) {
        // Close what is open, and start the tail by reopening it.
        head += "</span>".repeat(open.length);
        tail = open.join("");
        done = true;
      }
      continue;
    }
    // The cut falls inside this text chunk: take the characters up to it.
    const [before, after] = cutText(token.raw, offset - seen);
    head += before + "</span>".repeat(open.length);
    tail = open.join("") + after;
    done = true;
  }

  if (!done) {
    // `offset` is past the end: everything is typed and nothing is left.
    head += "</span>".repeat(open.length);
  }
  return [head, tail];
}

/** Cut an HTML text chunk after `chars` plain-text characters. */
function cutText(raw: string, chars: number): [string, string] {
  let taken = 0;
  let i = 0;
  while (i < raw.length && taken < chars) {
    const entity = entityAt(raw, i);
    i += entity ?? 1;
    taken++;
  }
  return [raw.slice(0, i), raw.slice(i)];
}

/** The length of the entity starting at `i`, or null when there is none. */
function entityAt(raw: string, i: number): number | null {
  if (raw[i] !== "&") return null;
  const end = raw.indexOf(";", i);
  // `&` on its own is a literal ampersand in practice; only a short, closed
  // run is an entity.
  if (end === -1 || end - i > 10) return null;
  return end - i + 1;
}

/** The HTML as a flat run of tags and text chunks. */
function walk(html: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < html.length) {
    if (html[i] === "<") {
      const end = html.indexOf(">", i);
      if (end === -1) {
        // Malformed: treat the remainder as text rather than dropping it.
        const rest = html.slice(i);
        out.push({ kind: "text", raw: rest, chars: countChars(rest) });
        break;
      }
      const raw = html.slice(i, end + 1);
      out.push({ kind: raw.startsWith("</") ? "close" : "open", raw, chars: 0 });
      i = end + 1;
      continue;
    }
    const next = html.indexOf("<", i);
    const raw = next === -1 ? html.slice(i) : html.slice(i, next);
    out.push({ kind: "text", raw, chars: countChars(raw) });
    i = next === -1 ? html.length : next;
  }
  return out;
}

function countChars(raw: string): number {
  let count = 0;
  let i = 0;
  while (i < raw.length) {
    const entity = entityAt(raw, i);
    i += entity ?? 1;
    count++;
  }
  return count;
}
