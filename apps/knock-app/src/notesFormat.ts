// Text edits behind the note editor's toolbar and table keys. Pure: they take
// the text and selection and return the new ones, so they can be tested in node.

export interface Edit {
  value: string;
  start: number;
  end: number;
}

/** `**bold**`-style markers around the selection, or off when already there. */
export function toggleWrap(value: string, start: number, end: number, marker: string): Edit {
  const m = marker.length;
  const inner = value.slice(start, end);
  if (inner.length >= 2 * m && inner.startsWith(marker) && inner.endsWith(marker)) {
    const text = inner.slice(m, -m);
    return { value: value.slice(0, start) + text + value.slice(end), start, end: start + text.length };
  }
  if (value.slice(start - m, start) === marker && value.slice(end, end + m) === marker) {
    return { value: value.slice(0, start - m) + inner + value.slice(end + m), start: start - m, end: end - m };
  }
  return {
    value: value.slice(0, start) + marker + inner + marker + value.slice(end),
    start: start + m,
    end: end + m,
  };
}

function lineBounds(value: string, start: number, end: number): [number, number] {
  const from = value.lastIndexOf("\n", start - 1) + 1;
  // A selection ending right after a newline does not take the next line.
  const last = end > start && value[end - 1] === "\n" ? end - 1 : end;
  const nl = value.indexOf("\n", last);
  return [from, nl === -1 ? value.length : nl];
}

/** Lines that are a block by themselves: headings, fences and table rows. */
const LONE_LINE = /^\s*(?:#{1,6} |```|~~~|\|)/;
const BLOCK_START = /^\s*(?:[-*+] |\d+[.)] )/;

/** The paragraph or list item at `pos`, without the newline after it. */
export function paragraphAt(value: string, pos: number): [number, number] {
  let [from, to] = lineBounds(value, pos, pos);
  const own = value.slice(from, to);
  if (!own.trim()) return [pos, pos];
  if (LONE_LINE.test(own)) return [from, to];
  while (from > 0 && !BLOCK_START.test(value.slice(from, to))) {
    const [start, end] = lineBounds(value, from - 1, from - 1);
    const line = value.slice(start, end);
    if (!line.trim() || LONE_LINE.test(line)) break;
    from = start;
  }
  while (to < value.length) {
    const [start, end] = lineBounds(value, to + 1, to + 1);
    const line = value.slice(start, end);
    if (!line.trim() || LONE_LINE.test(line) || BLOCK_START.test(line)) break;
    to = end;
  }
  return [from, to];
}

const LIST_PREFIX = /^(\s*)(?:[-*+] \[[ xX]\] |[-*+] |\d+[.)] |> )/;

/** Starts every selected line with `prefix(i)`, or removes it when they all
 *  have it. Another list marker is replaced, so a list can switch kind. */
export function toggleLinePrefix(
  value: string,
  start: number,
  end: number,
  prefix: (i: number) => string,
  is: RegExp,
): Edit {
  const [from, to] = lineBounds(value, start, end);
  const lines = value.slice(from, to).split("\n");
  const all = lines.every((l) => !l.trim() || is.test(l));
  let i = 0;
  const out = lines.map((l) => {
    if (!l.trim() && lines.length > 1) return l;
    if (all) return l.replace(is, "$1");
    const indent = /^\s*/.exec(l)![0];
    return indent + prefix(i++) + l.slice(indent.length).replace(LIST_PREFIX, "");
  });
  const text = out.join("\n");
  const single = lines.length === 1 && start === end;
  const caret = single ? start + (text.length - (to - from)) : from + text.length;
  return {
    value: value.slice(0, from) + text + value.slice(to),
    start: single ? Math.max(from, caret) : from,
    end: single ? Math.max(from, caret) : from + text.length,
  };
}

/** No heading → `#` → `##` → `###` → none, on the caret's line. */
export function cycleHeading(value: string, start: number): Edit {
  const [from, to] = lineBounds(value, start, start);
  const line = value.slice(from, to);
  const level = /^(#{1,6}) /.exec(line)?.[1].length ?? 0;
  const body = line.replace(/^#{1,6} /, "");
  const next = level >= 3 ? body : `${"#".repeat(level + 1)} ${body}`;
  const caret = from + next.length - (to - start);
  return { value: value.slice(0, from) + next + value.slice(to), start: caret, end: caret };
}

/** `[text](url)` with the part still to write selected. */
export function insertLink(value: string, start: number, end: number): Edit {
  const sel = value.slice(start, end);
  if (/^(https?:\/\/|mailto:)\S+$/i.test(sel)) {
    const text = `[](${sel})`;
    return { value: value.slice(0, start) + text + value.slice(end), start: start + 1, end: start + 1 };
  }
  const text = `[${sel}](url)`;
  const urlAt = start + sel.length + 3;
  return { value: value.slice(0, start) + text + value.slice(end), start: urlAt, end: urlAt + 3 };
}

/** A fenced code block around the selected lines (or an empty one). */
export function insertCodeBlock(value: string, start: number, end: number): Edit {
  if (start === end) {
    const before = start > 0 && value[start - 1] !== "\n" ? "\n" : "";
    const text = `${before}\`\`\`\n\n\`\`\`\n`;
    const caret = start + before.length + 4;
    return { value: value.slice(0, start) + text + value.slice(end), start: caret, end: caret };
  }
  const [from, to] = lineBounds(value, start, end);
  const body = value.slice(from, to);
  const text = `\`\`\`\n${body}\n\`\`\``;
  return { value: value.slice(0, from) + text + value.slice(to), start: from + 4, end: from + 4 + body.length };
}

/** `text` on its own lines at the caret (a blank line before when needed). */
export function insertBlock(value: string, at: number, text: string, select?: [number, number]): Edit {
  const lineStart = value.lastIndexOf("\n", at - 1) + 1;
  const atLineEnd = value.indexOf("\n", at);
  const pos = value.slice(lineStart, at).trim() ? (atLineEnd === -1 ? value.length : atLineEnd) : lineStart;
  const head = value.slice(0, pos);
  const sep = !head ? "" : head.endsWith("\n\n") ? "" : head.endsWith("\n") ? "\n" : "\n\n";
  const tail = value.slice(pos);
  const after = tail.startsWith("\n") || !tail ? "" : "\n";
  const begin = pos + sep.length;
  const [a, b] = select ?? [text.length, text.length];
  return { value: head + sep + text + after + tail, start: begin + a, end: begin + b };
}

// ---------- tables ----------

const SEPARATOR_CELL = /^:?-+:?$/;

/** Cells of a `| a | b |` row (escaped `\|` stays inside its cell). */
export function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      cur += "\\|";
      i++;
    } else if (s[i] === "|") {
      cells.push(cur.trim());
      cur = "";
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

const isTableLine = (line: string) => line.trimStart().startsWith("|");
const isSeparator = (cells: string[]) => cells.length > 0 && cells.every((c) => SEPARATOR_CELL.test(c));

interface TableAt {
  from: number;
  to: number;
  rows: string[][];
  row: number;
  col: number;
}

/** The table (lines starting with `|`) around `pos`, and the caret's cell. */
export function tableAt(value: string, pos: number): TableAt | null {
  const lines = value.split("\n");
  let offset = 0;
  let line = 0;
  while (line < lines.length - 1 && offset + lines[line].length < pos) {
    offset += lines[line].length + 1;
    line++;
  }
  if (!isTableLine(lines[line])) return null;
  let first = line;
  while (first > 0 && isTableLine(lines[first - 1])) first--;
  let last = line;
  while (last < lines.length - 1 && isTableLine(lines[last + 1])) last++;
  const from = lines.slice(0, first).reduce((n, l) => n + l.length + 1, 0);
  const to = from + lines.slice(first, last + 1).join("\n").length;
  const before = lines[line].slice(0, pos - offset);
  const pipes = (before.trimStart().replace(/\\\|/g, "").match(/\|/g) ?? []).length;
  return {
    from,
    to,
    rows: lines.slice(first, last + 1).map(splitRow),
    row: line - first,
    col: Math.max(0, pipes - 1),
  };
}

interface Laid {
  text: string;
  /** [row][col] → [start, end] of the cell's text inside `text`. */
  cells: [number, number][][];
}

function layTable(rows: string[][]): Laid {
  const cols = Math.max(...rows.map((r) => r.length));
  const sep = rows.findIndex(isSeparator);
  const full = rows.map((r) => [...r, ...Array<string>(cols - r.length).fill("")]);
  const width = Array.from({ length: cols }, (_, c) =>
    Math.max(3, ...full.filter((_, i) => i !== sep).map((r) => [...r[c]].length)),
  );
  const cells: [number, number][][] = [];
  const lines: string[] = [];
  let offset = 0;
  full.forEach((r, i) => {
    let line = "|";
    const spans: [number, number][] = [];
    r.forEach((cell, c) => {
      let text = cell;
      if (i === sep) {
        const left = cell.startsWith(":");
        const right = cell.endsWith(":") && cell.length > 1;
        text = (left ? ":" : "") + "-".repeat(width[c] - (left ? 1 : 0) - (right ? 1 : 0)) + (right ? ":" : "");
      }
      const start = offset + line.length + 1;
      spans.push([start, start + text.length]);
      line += ` ${text}${" ".repeat(Math.max(0, width[c] - [...text].length))} |`;
    });
    cells.push(spans);
    lines.push(line);
    offset += line.length + 1;
  });
  return { text: lines.join("\n"), cells };
}

/** A new table: `headers` as the first row, then `rows` empty rows. The
 *  first header is selected. */
export function newTable(headers: string[], rows: number): { text: string; select: [number, number] } {
  const all = [headers, headers.map(() => "---"), ...Array.from({ length: rows }, () => headers.map(() => ""))];
  const laid = layTable(all);
  return { text: laid.text, select: laid.cells[0][0] };
}

export type TableMove = "next" | "prev" | "newRow";

/** Tab, Shift+Tab or Enter inside a table: realigns its columns and moves to
 *  the next / previous cell (adding a row past the end) or a new row below,
 *  selecting the cell's text. Enter on an empty last row leaves the table.
 *  Null when the caret is not in a table. */
export function tableKey(value: string, pos: number, move: TableMove): Edit | null {
  const at = tableAt(value, pos);
  if (!at) return null;
  const rows = at.rows.map((r) => [...r]);
  const cols = Math.max(...rows.map((r) => r.length));
  const sep = rows.findIndex(isSeparator);
  const empty = () => Array<string>(cols).fill("");
  let row = at.row;
  let col = Math.min(at.col, cols - 1);

  if (move === "newRow") {
    const current = rows[row];
    if (row === rows.length - 1 && row !== sep && row > 0 && current.every((c) => !c)) {
      rows.pop();
      const laid = layTable(rows);
      const text = laid.text + "\n";
      const end = at.from + text.length;
      const rest = value.slice(at.to + 1);
      return { value: value.slice(0, at.from) + text + rest, start: end, end };
    }
    const after = row < sep ? sep : row;
    rows.splice(after + 1, 0, empty());
    row = after + 1;
    col = 0;
  } else if (move === "next") {
    do {
      col++;
      if (col >= cols) {
        col = 0;
        row++;
      }
    } while (row === sep);
    if (row >= rows.length) rows.push(empty());
  } else {
    do {
      col--;
      if (col < 0) {
        col = cols - 1;
        row--;
      }
    } while (row === sep);
    if (row < 0) {
      row = 0;
      col = 0;
    }
  }
  const laid = layTable(rows);
  const [a, b] = laid.cells[row][col];
  return {
    value: value.slice(0, at.from) + laid.text + value.slice(at.to),
    start: at.from + a,
    end: at.from + b,
  };
}

// ---------- images ----------

export const IMAGE_EXTENSIONS = ["png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg"];

export const IMAGE_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

export const imageType = (path: string): string | undefined => IMAGE_TYPES[path.split(".").pop()?.toLowerCase() ?? ""];

/** `attachments/<file>`: an image stored next to the notes. */
export function isAttachment(href: string): boolean {
  return /^(?:\.\/)?attachments\/[^/\\]+$/.test(href);
}

/** The attachment paths a note's text uses, once each. */
export function attachmentsIn(markdown: string): string[] {
  const found = new Set<string>();
  for (const m of markdown.matchAll(/!\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))/g)) {
    let href = m[1] ?? m[2];
    try {
      href = decodeURI(href);
    } catch {
      // keep as written
    }
    if (isAttachment(href)) found.add(href.replace(/^\.\//, ""));
  }
  return [...found];
}

/** Markdown for an image; alt text from the file name. */
export function imageMarkdown(path: string, name: string): string {
  const alt = name.replace(/\.[^.]+$/, "").replace(/[[\]]/g, "").trim() || "image";
  const href = /[\s()<>]/.test(path) ? `<${path}>` : path;
  return `![${alt}](${href})`;
}
