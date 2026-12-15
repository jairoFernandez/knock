// Open notes: tabs, each with the notes visited in it, like a browser's. Pure,
// so it can be tested in node.

import type { NoteScope } from "./notesModel.js";

export interface NoteId {
  scope: NoteScope;
  name: string;
}

export interface NoteTab {
  id: number;
  /** Notes visited, oldest first. Empty in a new tab. */
  entries: readonly NoteId[];
  /** The one on screen. */
  at: number;
}

export interface NoteTabs {
  tabs: readonly NoteTab[];
  /** Id of the tab on screen. */
  active: number;
}

const MAX_ENTRIES = 50;

export const NO_TABS: NoteTabs = { tabs: [], active: 0 };

const same = (a: NoteId | null, b: NoteId | null) => a === b || (!!a && !!b && a.scope === b.scope && a.name === b.name);

export const noteOf = (tab: NoteTab | undefined): NoteId | null => tab?.entries[tab.at] ?? null;

const activeTab = (s: NoteTabs) => s.tabs.find((t) => t.id === s.active);

export const currentNote = (s: NoteTabs): NoteId | null => noteOf(activeTab(s));

const patch = (s: NoteTabs, tab: NoteTab): NoteTabs => ({ ...s, tabs: s.tabs.map((t) => (t.id === tab.id ? tab : t)) });

/** Opens the note in the tab on screen; the one it had stays behind it. */
export function visit(s: NoteTabs, note: NoteId): NoteTabs {
  const tab = activeTab(s);
  if (!tab) return openInNewTab(s, note);
  if (same(noteOf(tab), note)) return s;
  const entries = [...tab.entries.slice(0, tab.at + 1), note].slice(-MAX_ENTRIES);
  return patch(s, { ...tab, entries, at: entries.length - 1 });
}

/** Goes to the tab that shows the note, or opens it in the one on screen. */
export function openNote(s: NoteTabs, note: NoteId): NoteTabs {
  if (same(currentNote(s), note)) return s;
  const tab = s.tabs.find((t) => same(noteOf(t), note));
  return tab ? { ...s, active: tab.id } : visit(s, note);
}

/** A tab next to the one on screen; without a note, the empty one if any. */
export function openInNewTab(s: NoteTabs, note: NoteId | null): NoteTabs {
  const empty = note ? undefined : s.tabs.find((t) => !t.entries.length);
  if (empty) return { ...s, active: empty.id };
  const id = Math.max(0, ...s.tabs.map((t) => t.id)) + 1;
  const i = s.tabs.findIndex((t) => t.id === s.active) + 1 || s.tabs.length;
  const tab: NoteTab = { id, entries: note ? [note] : [], at: 0 };
  return { tabs: [...s.tabs.slice(0, i), tab, ...s.tabs.slice(i)], active: id };
}

export function canStep(s: NoteTabs, delta: number): boolean {
  const tab = activeTab(s);
  return !!tab?.entries[tab.at + delta];
}

/** Back (-1) or forward (1) among the notes visited in the tab. */
export function stepNote(s: NoteTabs, delta: number): NoteTabs {
  const tab = activeTab(s);
  return tab && canStep(s, delta) ? patch(s, { ...tab, at: tab.at + delta }) : s;
}

export function activateTab(s: NoteTabs, id: number): NoteTabs {
  return s.active !== id && s.tabs.some((t) => t.id === id) ? { ...s, active: id } : s;
}

/** The next (1) or previous (-1) tab, around the ends. */
export function cycleTab(s: NoteTabs, delta: number): NoteTabs {
  const i = s.tabs.findIndex((t) => t.id === s.active);
  return i < 0 ? s : activateTab(s, s.tabs[(i + delta + s.tabs.length) % s.tabs.length].id);
}

export function closeTab(s: NoteTabs, id: number): NoteTabs {
  const i = s.tabs.findIndex((t) => t.id === id);
  if (i < 0) return s;
  const tabs = s.tabs.filter((t) => t.id !== id);
  return { tabs, active: s.active === id ? (tabs[i] ?? tabs[i - 1])?.id ?? 0 : s.active };
}

/** Forgets the notes that are gone. A tab left without any closes. */
export function removeNotes(s: NoteTabs, gone: (note: NoteId) => boolean): NoteTabs {
  let next = s;
  for (const tab of s.tabs) {
    if (!tab.entries.some(gone)) continue;
    const entries: NoteId[] = [];
    let at = 0;
    tab.entries.forEach((note, i) => {
      // Two visits to a note with only removed ones in between are one.
      if (!gone(note) && !same(entries[entries.length - 1] ?? null, note)) entries.push(note);
      if (i === tab.at) at = Math.max(0, entries.length - 1);
    });
    next = entries.length ? patch(next, { ...tab, entries, at }) : closeTab(next, tab.id);
  }
  return next;
}

export function renameNote(s: NoteTabs, from: NoteId, to: NoteId): NoteTabs {
  return {
    ...s,
    tabs: s.tabs.map((t) =>
      t.entries.some((n) => same(n, from)) ? { ...t, entries: t.entries.map((n) => (same(n, from) ? to : n)) } : t,
    ),
  };
}

/** Tabs stored as JSON; none when they can't be read. */
export function parseTabs(raw: string | null): NoteTabs {
  try {
    const saved = JSON.parse(raw ?? "") as NoteTabs;
    const tabs: NoteTab[] = [];
    for (const { id, entries, at } of saved.tabs) {
      const valid =
        Number.isInteger(id) &&
        !tabs.some((t) => t.id === id) &&
        entries.every((n) => (n.scope === "global" || n.scope === "workspace") && typeof n.name === "string");
      if (valid && entries[at]) tabs.push({ id, entries, at });
    }
    if (!tabs.length) return NO_TABS;
    return { tabs, active: tabs.some((t) => t.id === saved.active) ? saved.active : tabs[0].id };
  } catch {
    return NO_TABS;
  }
}
