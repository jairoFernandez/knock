// [[References]] between notes, mirroring `knock_core::note_graph` (no DOM, no
// Tauri): unit-tested in tests/noteRefs.test.mjs.

import type { NoteScope } from "./notesModel.js";

export interface NoteLink {
  raw: string;
  kind: "note" | "request" | "flow" | "broken";
  scope?: NoteScope;
  target: string;
  heading?: string;
  heading_found?: boolean;
  line?: number;
}

export interface IndexedNote {
  scope: NoteScope;
  name: string;
  encrypted: boolean;
  tags: string[];
  headings: string[];
  links: NoteLink[];
  relations: string[];
  /** Agent changes waiting for review. */
  pending?: PendingReview | null;
}

export interface PendingReview {
  created: boolean;
  changes: number;
  by: Array<{ agent: string; project?: string }>;
  last_at: number;
  /** Last change included; approving covers up to it. */
  upto: number;
}

export interface NotesIndex {
  notes: IndexedNote[];
  requests: string[];
  flows: string[];
}

export const EMPTY_INDEX: NotesIndex = { notes: [], requests: [], flows: [] };

export type ResolvedRef =
  | { kind: "note"; scope: NoteScope; name: string; heading: string | null }
  | { kind: "self"; heading: string }
  | { kind: "request" | "flow"; path: string }
  /** `create` is the note that would fix the reference. */
  | { kind: "broken"; create: { scope: NoteScope; name: string } | null };

interface ParsedRef {
  kind: "note" | "request" | "flow";
  scope: NoteScope | null;
  target: string;
  alias: string | null;
}

/** `inner` is what goes between the brackets. */
export function parseRef(inner: string): ParsedRef {
  const bar = inner.indexOf("|");
  let target = (bar < 0 ? inner : inner.slice(0, bar)).replace(/\\$/, "").trim();
  const alias = bar < 0 ? null : inner.slice(bar + 1).trim() || null;
  let kind: ParsedRef["kind"] = "note";
  let scope: NoteScope | null = null;
  const m = /^\s*(global|workspace|request|flow)\s*:/i.exec(target);
  if (m) {
    const prefix = m[1].toLowerCase();
    if (prefix === "global" || prefix === "workspace") scope = prefix;
    else kind = prefix as "request" | "flow";
    target = target.slice(m[0].length).trim();
  }
  return { kind, scope, target, alias };
}

/** `[name, heading]` readings, the longest name first (`#` is legal in names). */
function nameCandidates(target: string): Array<[string, string | null]> {
  const out: Array<[string, string | null]> = [[target.trim(), null]];
  for (let i = target.lastIndexOf("#"); i > 0; i = target.lastIndexOf("#", i - 1)) {
    const name = target.slice(0, i).trim();
    const heading = target.slice(i + 1).trim();
    if (name && heading) out.push([name, heading]);
  }
  return out;
}

const other = (s: NoteScope): NoteScope => (s === "global" ? "workspace" : "global");

function findNote(index: NotesIndex, scope: NoteScope, name: string): IndexedNote | undefined {
  const lower = name.toLowerCase();
  return (
    index.notes.find((n) => n.scope === scope && n.name === name) ??
    index.notes.find((n) => n.scope === scope && n.name.toLowerCase() === lower)
  );
}

export function resolveRef(index: NotesIndex, from: NoteScope, inner: string): ResolvedRef {
  const ref = parseRef(inner);
  if (ref.kind !== "note") {
    const file = ref.target.endsWith(".toml") ? ref.target : `${ref.target}.toml`;
    const files = ref.kind === "request" ? index.requests : index.flows;
    const dir = ref.kind === "request" ? "requests" : "flows";
    const path = [file, `${dir}/${file}`].find((p) => files.includes(p));
    return path ? { kind: ref.kind, path } : { kind: "broken", create: null };
  }
  if (ref.target.startsWith("#")) return { kind: "self", heading: ref.target.slice(1).trim() };
  const scopes = ref.scope ? [ref.scope] : [from, other(from)];
  const candidates = nameCandidates(ref.target);
  for (const [name, heading] of candidates) {
    for (const scope of scopes) {
      const note = findNote(index, scope, name);
      if (note) return { kind: "note", scope, name: note.name, heading };
    }
  }
  const name = candidates[candidates.length - 1][0];
  return { kind: "broken", create: name ? { scope: scopes[0], name } : null };
}

/** What a reference shows: its alias, or the target without prefix. */
export function refLabel(inner: string): string {
  const ref = parseRef(inner);
  return ref.alias ?? ref.target.replace(/^#\s*/, "").replace(/\s*#\s*/g, " › ");
}

/** Headings in a reference can be a path (`A#B`): the last one counts. */
export function sameHeading(heading: string, text: string): boolean {
  const last = heading.slice(heading.lastIndexOf("#") + 1).trim().toLowerCase();
  return text.trim().toLowerCase() === last;
}

export interface RefContext {
  /** Offset right after `[[`. */
  start: number;
  query: string;
}

/** The unfinished reference the caret is in, if any. */
export function refContext(text: string, caret: number): RefContext | null {
  const lineStart = text.lastIndexOf("\n", caret - 1) + 1;
  const before = text.slice(lineStart, caret);
  const open = before.lastIndexOf("[[");
  if (open < 0) return null;
  const query = before.slice(open + 2);
  if (/[[\]|]/.test(query)) return null;
  if ((before.slice(0, open).match(/`/g) ?? []).length % 2) return null;
  return { start: lineStart + open + 2, query };
}

export interface RefSuggestion {
  insert: string;
  label: string;
  detail: string;
}

const MAX_SUGGESTIONS = 30;

/** Shortest text that resolves to the note from `from`, or null if none does. */
export function refTo(index: NotesIndex, from: NoteScope, note: { scope: NoteScope; name: string }): string | null {
  for (const text of [note.name, `${note.scope}:${note.name}`]) {
    if (/[[\]|\n]/.test(text)) return null;
    const r = resolveRef(index, from, text);
    if (r.kind === "note" && r.scope === note.scope && r.name === note.name && r.heading === null) return text;
  }
  return null;
}

export function suggestRefs(
  index: NotesIndex,
  from: NoteScope,
  query: string,
  ownHeadings: readonly string[] = [],
): RefSuggestion[] {
  const hash = query.lastIndexOf("#");
  if (hash >= 0) {
    const base = query.slice(0, hash);
    const needle = query.slice(hash + 1).trim().toLowerCase();
    const r = base.trim() ? resolveRef(index, from, base) : null;
    const headings = !base.trim()
      ? ownHeadings
      : r?.kind === "note"
        ? findNote(index, r.scope, r.name)?.headings ?? []
        : null;
    if (headings) {
      return headings
        .filter((h) => h.toLowerCase().includes(needle) && !/[[\]|]/.test(h))
        .slice(0, MAX_SUGGESTIONS)
        .map((h) => ({ insert: `${base}#${h}`, label: h, detail: "heading" }));
    }
  }

  const q = query.trim().toLowerCase();
  const all: Array<RefSuggestion & { text: string }> = [];
  for (const scope of [from, other(from)]) {
    for (const n of index.notes) {
      if (n.scope !== scope) continue;
      const insert = refTo(index, from, n);
      if (insert === null) continue;
      const detail = n.encrypted ? `${scope} · encrypted` : scope;
      all.push({ insert, label: n.name, detail, text: `${scope}:${n.name}` });
    }
  }
  const short = (p: string, dir: string) => p.replace(new RegExp(`^${dir}/`), "").replace(/\.toml$/, "");
  for (const p of index.requests) {
    const t = `request:${short(p, "requests")}`;
    all.push({ insert: t, label: short(p, "requests"), detail: "request", text: t });
  }
  for (const p of index.flows) {
    const t = `flow:${short(p, "flows")}`;
    all.push({ insert: t, label: short(p, "flows"), detail: "flow", text: t });
  }
  const rank = (s: RefSuggestion & { text: string }) =>
    s.label.toLowerCase().startsWith(q) ? 0 : s.label.toLowerCase().includes(q) ? 1 : 2;
  return all
    .filter((s) => s.text.toLowerCase().includes(q))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, MAX_SUGGESTIONS)
    .map(({ insert, label, detail }) => ({ insert, label, detail }));
}

export interface RefEdit {
  start: number;
  end: number;
  text: string;
}

/**
 * Edit that completes the reference at the caret: replaces the rest of its
 * target when it was already closed, closes it otherwise.
 */
export function completeRef(text: string, caret: number, ctx: RefContext, insert: string): RefEdit {
  const after = text.slice(caret);
  const closed = /^[^[\]|\n]*\]\]/.exec(after);
  if (closed) return { start: ctx.start, end: caret + closed[0].length, text: `${insert}]]` };
  const aliased = /^([^[\]|\n]*)\|[^[\]\n]*\]\]/.exec(after);
  if (aliased) return { start: ctx.start, end: caret + aliased[1].length, text: insert };
  return { start: ctx.start, end: caret + (after.startsWith("]") ? 1 : 0), text: `${insert}]]` };
}

export interface Backlink {
  scope: NoteScope;
  name: string;
  count: number;
}

/** Notes that link to this one. */
export function backlinksOf(index: NotesIndex, scope: NoteScope, name: string): Backlink[] {
  const out: Backlink[] = [];
  for (const n of index.notes) {
    if (n.scope === scope && n.name === name) continue;
    const count = n.links.filter((l) => l.kind === "note" && l.scope === scope && l.target === name).length;
    if (count) out.push({ scope: n.scope, name: n.name, count });
  }
  return out;
}

/** Inner text of a raw `[[reference]]`. */
export function innerOf(raw: string): string {
  return raw.replace(/^!?\[\[/, "").replace(/\]\]$/, "");
}

export function authorsLabel(pending: PendingReview): string {
  return pending.by.map((a) => (a.project ? `${a.agent} (${a.project})` : a.agent)).join(", ") || "an agent";
}

/** Hide secret values in text shown as source (diffs). */
export function maskSecrets(text: string): string {
  let fence: string | null = null;
  return text
    .split("\n")
    .map((line) => {
      const f = /^[\s>*+-]*(`{3,}|~{3,})\s*(\S*)/.exec(line);
      if (fence !== null) {
        if (f && f[1].startsWith(fence) && !f[2]) {
          fence = null;
          return line;
        }
        return "••••";
      }
      if (f && f[2].toLowerCase() === "secret") {
        fence = f[1];
        return line;
      }
      return line.replace(/\|\|[^|\n]+\|\|/g, "||••••||");
    })
    .join("\n");
}
