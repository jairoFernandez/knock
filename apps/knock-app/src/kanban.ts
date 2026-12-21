// Kanban boards in notes: a fenced block, plain text that agents can write and
// git can diff.
//
//   ```kanban
//   ## To do
//   - Write the spec
//   ## Doing
//   - [ ] Build it
//   ## Done
//   - [x] Ship it
//   ```
//
// A column is a heading (`#`, `##`, `###`) or a line ending in `:`; a card is
// a list item. In the preview a card moves between columns with ◀ ▶, which
// rewrites this text (see `moveKanbanCard`).

export interface KanbanCard {
  text: string;
  done: boolean;
  /** Line of the block this card is on. */
  line: number;
  /** Indented lines under the card, they move with it. */
  detail: string[];
}

export interface KanbanColumn {
  title: string;
  /** Line of the heading, -1 for cards above the first one. */
  line: number;
  cards: KanbanCard[];
}

const HEADING = /^\s{0,3}#{1,3}\s+(.*?)\s*#*\s*$/;
const COLON = /^([^-*+\s][^:]*?):\s*$/;
const CARD = /^ {0,3}(?:[-*+]|\d+[.)])\s+(?:\[([ xX])\]\s+)?(.*\S)\s*$/;
const INDENTED = /^(?: {2,}|\t)\S/;

export function parseKanban(src: string): KanbanColumn[] {
  const columns: KanbanColumn[] = [];
  const lines = src.split("\n");
  for (let line = 0; line < lines.length; line++) {
    const raw = lines[line];
    const h = HEADING.exec(raw) ?? COLON.exec(raw.trim());
    if (h && h[1]) {
      columns.push({ title: h[1].trim(), line, cards: [] });
      continue;
    }
    const c = CARD.exec(raw);
    if (!c) continue;
    if (!columns.length) columns.push({ title: "", line: -1, cards: [] });
    const detail: string[] = [];
    while (line + 1 < lines.length && INDENTED.test(lines[line + 1])) {
      detail.push(lines[++line].trim().replace(/^(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, ""));
    }
    columns[columns.length - 1].cards.push({
      text: c[2],
      done: c[1] !== undefined && c[1] !== " ",
      line: line - detail.length,
      detail,
    });
  }
  return columns;
}

/** Same text for the renderer and for finding the block again in the note. */
export function kanbanSignature(block: string): string {
  let h = 0x811c9dc5;
  const norm = block
    .split("\n")
    .map((l) => l.trim())
    .join("\n")
    .trim();
  for (let i = 0; i < norm.length; i++) {
    h ^= norm.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

const FENCE = /^(\s*)(`{3,}|~{3,})\s*([^\s`]*)/;

/** Content line ranges [start, end) of the fenced blocks written in `lang`. */
function fencedBlocks(lines: string[], lang: string): { start: number; end: number }[] {
  const found: { start: number; end: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = FENCE.exec(lines[i].replace(/^(\s*>\s?)+/, ""));
    if (!m) continue;
    const marker = m[2];
    let j = i + 1;
    while (j < lines.length) {
      const c = FENCE.exec(lines[j].replace(/^(\s*>\s?)+/, ""));
      if (c && c[2][0] === marker[0] && c[2].length >= marker.length && lines[j].replace(/^(\s*>\s?)+/, "").trim() === c[2]) break;
      j++;
    }
    if (m[3].toLowerCase() === lang) found.push({ start: i + 1, end: j });
    i = j;
  }
  return found;
}

/**
 * Move the card `card` of column `col` of the board with signature `sig` one
 * column to the left (-1) or right (+1). Returns the note unchanged when the
 * board or the card is not found.
 */
export function moveKanbanCard(note: string, sig: string, col: number, card: number, step: -1 | 1): string {
  const lines = note.split("\n");
  const block = fencedBlocks(lines, "kanban").find((b) => kanbanSignature(lines.slice(b.start, b.end).join("\n")) === sig);
  if (!block) return note;
  const inner = lines.slice(block.start, block.end);
  const columns = parseKanban(inner.join("\n"));
  const to = col + step;
  const from = columns[col];
  const item = from?.cards[card];
  if (!item || to < 0 || to >= columns.length) return note;
  const size = 1 + item.detail.length;
  const moved = inner.slice(item.line, item.line + size);
  inner.splice(item.line, size);
  // Where the target column ends: after its last card, or after its heading.
  const target = columns[to];
  const cards = target.cards.filter((c) => c !== item);
  const last = cards[cards.length - 1];
  let at = last ? last.line + 1 + last.detail.length : target.line + 1;
  if (item.line < at) at -= size; // everything below the removed lines moved up
  inner.splice(at, 0, ...moved);
  return [...lines.slice(0, block.start), ...inner, ...lines.slice(block.end)].join("\n");
}
