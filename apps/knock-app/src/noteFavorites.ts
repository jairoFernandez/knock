import { useCallback, useMemo, useState } from "react";
import type { NoteScope } from "./notesModel";
import type { NoteId } from "./notesTabs";

// Kept in this machine and not with the notes: those of a workspace can be
// shared, and a favorite is of who marks it.
const storeKey = (scope: NoteScope, root: string | null) =>
  `knock.notes.favorites:${scope === "global" ? "global" : root ?? ""}`;

/** Names of the favorite notes of a store, the latest marked last. */
export function readFavorites(scope: NoteScope, root: string | null): string[] {
  if (scope === "workspace" && !root) return [];
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey(scope, root)) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((n): n is string => typeof n === "string") : [];
  } catch {
    return [];
  }
}

export function useNoteFavorites(root: string | null) {
  const [version, setVersion] = useState(0);
  const names = useMemo(
    () => ({ global: readFavorites("global", root), workspace: readFavorites("workspace", root) }),
    // version: what is stored changed.
    [root, version],
  );

  const change = useCallback(
    (scope: NoteScope, edit: (names: string[]) => string[]) => {
      try {
        localStorage.setItem(storeKey(scope, root), JSON.stringify(edit(readFavorites(scope, root))));
      } catch {
        // not remembered
      }
      setVersion((v) => v + 1);
    },
    [root],
  );

  const has = (n: NoteId) => names[n.scope].includes(n.name);
  const drop = (n: NoteId) => change(n.scope, (all) => all.filter((x) => x !== n.name));
  const toggle = (n: NoteId) =>
    change(n.scope, (all) => (all.includes(n.name) ? all.filter((x) => x !== n.name) : [...all, n.name]));
  const rename = (n: NoteId, to: string) => change(n.scope, (all) => all.map((x) => (x === n.name ? to : x)));
  return { names, has, drop, toggle, rename };
}
