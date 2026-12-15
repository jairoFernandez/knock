import { invoke } from "@tauri-apps/api/core";
import { useEffect, useMemo, useRef, useState } from "react";
import { t } from "./i18n";
import { Marked } from "./Marked";
import { readFavorites } from "./noteFavorites";
import type { NotesIndex } from "./noteRefs";
import type { NoteScope } from "./notesModel";
import type { GlobalRailMode, ProjectRailMode } from "./Rail";
import { rankItems, type Searchable } from "./searchModel";
import { TOOLS, type ToolKey } from "./tools/registry";
import * as training from "./training/api";
import type { FileEntry, RecentEntry, TreeEntry } from "./types";

/** Where a result leads. */
export type SearchTarget =
  | { kind: "note"; scope: NoteScope; name: string; query?: string }
  | { kind: "entry"; rel: string }
  | { kind: "file"; rel: string }
  | { kind: "workspace"; root: string }
  | { kind: "tool"; tool: ToolKey }
  | { kind: "global"; mode: GlobalRailMode }
  | { kind: "project"; mode: ProjectRailMode }
  | { kind: "kubeconfig"; name: string; project: string }
  | { kind: "problem" | "lesson" | "design"; id: string };

/** A note whose text, name or tags have the words of a query. */
export interface NoteHit {
  scope: NoteScope;
  name: string;
  encrypted: boolean;
  line: number | null;
  snippet: string | null;
}

interface Item extends Searchable {
  key: string;
  label: string;
  target: SearchTarget;
  /** Offered before anything is written. */
  start?: boolean;
}

interface Props {
  workspaceRoot: string | null;
  workspaceName?: string | null;
  entries: readonly TreeEntry[];
  onOpen: (target: SearchTarget) => void;
  onClose: () => void;
}

interface Catalog {
  requests: { path: string; url: string }[];
}

const MAX_RESULTS = 80;
const SEARCH_MS = 120;

const ENTRY_LABELS: Record<TreeEntry["kind"], string> = {
  request: "Request",
  flow: "Flow",
  environment: "Environment",
  fragment: "Fragment",
  config: "Configuration",
  openapi: "OpenAPI",
  other: "File",
};

const PROJECT_VIEWS: [ProjectRailMode, string][] = [
  ["workspace", "Workspace"],
  ["files", "Files"],
  ["git", "Git"],
  ["mock", "Mock server"],
  ["notes", "Notes"],
];
const GLOBAL_VIEWS: [GlobalRailMode, string][] = [
  ["requests", "Requests"],
  ["kube", "Kubeconfigs"],
  ["notes", "Notes"],
  ["train", "Train"],
];

const baseName = (path: string) => path.split(/[/\\]/).pop() ?? path;

/** Everything there is to open in Knock, by name; notes also by their text. */
export function SearchPalette({ workspaceRoot, workspaceName, entries, onOpen, onClose }: Props) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [loaded, setLoaded] = useState<Record<string, Item[]>>({});
  const [urls, setUrls] = useState<ReadonlyMap<string, string>>(new Map());
  const [hits, setHits] = useState<{ query: string; notes: NoteHit[] }>({ query: "", notes: [] });
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let gone = false;
    // Each source arrives on its own: one that fails or is slow holds nothing.
    const load = (name: string, items: Promise<Item[]>) =>
      items.then(
        (list) => {
          if (!gone) setLoaded((l) => ({ ...l, [name]: list }));
        },
        () => undefined,
      );
    const scopeName = (scope: NoteScope) => (scope === "global" ? t("Global") : workspaceName || t("Workspace"));

    void load(
      "notes",
      invoke<NotesIndex>("notes_index", { root: workspaceRoot }).then((index) => {
        const favorites = {
          global: readFavorites("global", workspaceRoot),
          workspace: readFavorites("workspace", workspaceRoot),
        };
        return index.notes.map((n) => {
          const favorite = favorites[n.scope].includes(n.name);
          return {
            key: `note:${n.scope}:${n.name}`,
            label: t("Note"),
            title: n.name,
            detail: `${favorite ? "★ " : ""}${scopeName(n.scope)}`,
            keywords: n.tags.map((tag) => `#${tag}`).join(" "),
            boost: favorite ? 6 : 2,
            start: favorite,
            target: { kind: "note", scope: n.scope, name: n.name },
          };
        });
      }),
    );
    void load(
      "workspaces",
      invoke<RecentEntry[]>("list_recents").then((recents) =>
        recents
          .filter((r) => r.root !== workspaceRoot)
          .map((r, i) => ({
            key: `workspace:${r.root}`,
            label: t("Workspace"),
            title: r.name || baseName(r.root),
            detail: r.root,
            boost: 1,
            start: i < 5,
            target: { kind: "workspace", root: r.root },
          })),
      ),
    );
    void load(
      "kubeconfigs",
      invoke<{ name: string; project: string }[]>("kubeconfig_list").then((list) =>
        list.map((k) => ({
          key: `kube:${k.project}/${k.name}`,
          label: "Kubeconfig",
          title: k.name,
          detail: k.project,
          target: { kind: "kubeconfig", name: k.name, project: k.project },
        })),
      ),
    );
    void load(
      "problems",
      training.overview().then((o) =>
        o.problems.map((p) => ({
          key: `problem:${p.id}`,
          label: t("Problem"),
          title: p.title,
          detail: p.topics.join(", "),
          target: { kind: "problem", id: p.id },
        })),
      ),
    );
    void load(
      "lessons",
      training.lessons().then((list) =>
        list.map((l) => ({
          key: `lesson:${l.id}`,
          label: t("Lesson"),
          title: l.title,
          keywords: l.summary,
          target: { kind: "lesson", id: l.id },
        })),
      ),
    );
    void load(
      "designs",
      training.designs().then((list) =>
        list.map((d) => ({
          key: `design:${d.id}`,
          label: t("Design"),
          title: d.title,
          detail: d.topics.join(", "),
          target: { kind: "design", id: d.id },
        })),
      ),
    );
    if (workspaceRoot) {
      void load(
        "files",
        invoke<FileEntry[]>("list_files", { root: workspaceRoot }).then((files) =>
          files
            .filter((f) => f.isText)
            .map((f) => ({
              key: `file:${f.rel}`,
              label: t("File"),
              title: baseName(f.rel),
              detail: f.rel,
              boost: -5,
              target: { kind: "file", rel: f.rel },
            })),
        ),
      );
      invoke<Catalog>("workspace_catalog", { root: workspaceRoot }).then(
        (c) => {
          if (!gone) setUrls(new Map(c.requests.map((r) => [r.path, r.url])));
        },
        () => undefined,
      );
    }
    return () => {
      gone = true;
    };
  }, [workspaceRoot, workspaceName]);

  useEffect(() => {
    const q = query.trim();
    if (!q) {
      setHits({ query: "", notes: [] });
      return;
    }
    let stale = false;
    const id = window.setTimeout(() => {
      invoke<NoteHit[]>("notes_search", { root: workspaceRoot, query: q }).then(
        (notes) => {
          if (!stale) setHits({ query: q, notes });
        },
        () => undefined,
      );
    }, SEARCH_MS);
    return () => {
      stale = true;
      window.clearTimeout(id);
    };
  }, [query, workspaceRoot]);

  const items = useMemo<Item[]>(() => {
    const own: Item[] = entries.map((e) => ({
      key: `entry:${e.rel}`,
      label: t(ENTRY_LABELS[e.kind]),
      title: e.name?.trim() || baseName(e.rel).replace(/\.toml$/, ""),
      detail: [e.method, urls.get(e.rel) ?? e.rel].filter(Boolean).join(" "),
      keywords: e.rel,
      boost: 2,
      target: { kind: "entry", rel: e.rel },
    }));
    const known = new Set(entries.map((e) => e.rel));
    const views: Item[] = workspaceRoot
      ? PROJECT_VIEWS.map(([mode, name]) => ({
          key: `view:${mode}`,
          label: t("Section"),
          title: t(name),
          boost: 3,
          start: true,
          target: { kind: "project", mode },
        }))
      : [];
    // In a workspace, only those it has no view of.
    const global: Item[] = GLOBAL_VIEWS.filter(([mode]) => !workspaceRoot || mode === "kube" || mode === "train").map(
      ([mode, name]) => ({
        key: `global:${mode}`,
        label: t("Section"),
        title: t(name),
        boost: 3,
        start: true,
        target: { kind: "global", mode },
      }),
    );
    const tools: Item[] = TOOLS.map((tool) => ({
      key: `tool:${tool.key}`,
      label: t("Tool"),
      title: t(tool.title),
      keywords: `${tool.title} ${tool.short} ${t(tool.description)}`,
      boost: 1,
      target: { kind: "tool", tool: tool.key },
    }));
    const files = (loaded.files ?? []).filter((f) => f.target.kind === "file" && !known.has(f.target.rel));
    return [
      ...(loaded.notes ?? []),
      ...views,
      ...global,
      ...(loaded.workspaces ?? []),
      ...own,
      ...tools,
      ...(loaded.kubeconfigs ?? []),
      ...(loaded.problems ?? []),
      ...(loaded.lessons ?? []),
      ...(loaded.designs ?? []),
      ...files,
    ];
  }, [entries, urls, loaded, workspaceRoot]);

  const results = useMemo(() => {
    const q = query.trim();
    if (!q) return items.filter((i) => i.start).map((item) => ({ item, hit: undefined }));
    const ranked = rankItems(items, q, MAX_RESULTS);
    const inText = new Map(
      hits.notes.filter((h) => h.snippet && hits.query === q).map((h) => [`note:${h.scope}:${h.name}`, h]),
    );
    const shown = new Set(ranked.map((i) => i.key));
    const byText = items.filter((i) => inText.has(i.key) && !shown.has(i.key));
    // The notes that only have it in their text, after what is named like it.
    return [...ranked, ...byText].map((item) => ({ item, hit: inText.get(item.key) }));
  }, [items, query, hits]);

  useEffect(() => setActive(0), [query]);
  const current = Math.min(active, results.length - 1);

  useEffect(() => {
    listRef.current?.querySelector(".active")?.scrollIntoView({ block: "nearest" });
  }, [current]);

  function pick(i: number) {
    const found = results[i];
    if (!found) return;
    const { target } = found.item;
    onOpen(target.kind === "note" && found.hit ? { ...target, query: query.trim() } : target);
  }

  function onKeyDown(e: React.KeyboardEvent) {
    if (e.nativeEvent.isComposing) return;
    const last = results.length - 1;
    if (e.key === "Escape") onClose();
    else if (e.key === "Enter") pick(current);
    else if (e.key === "ArrowDown") setActive(current >= last ? 0 : current + 1);
    else if (e.key === "ArrowUp") setActive(current <= 0 ? last : current - 1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  return (
    <div className="modal-backdrop search-backdrop" onMouseDown={onClose}>
      <div className="search-palette" role="dialog" aria-label={t("Search")} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKeyDown}>
        <input
          className="search-input"
          autoFocus
          placeholder={t("Search notes, requests, tools, workspaces…")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          spellCheck={false}
        />
        <div className="search-results" ref={listRef}>
          {results.map(({ item, hit }, i) => (
            <button
              key={item.key}
              className={`search-result${i === current ? " active" : ""}`}
              onMouseMove={() => i !== current && setActive(i)}
              onClick={() => pick(i)}
            >
              <span className="search-result-kind">{item.label}</span>
              <span className="search-result-text">
                <span className="search-result-title">
                  <Marked text={item.title} query={query} />
                </span>
                {item.detail && <span className="search-result-detail">{item.detail}</span>}
                {hit?.snippet && (
                  <span className="search-result-snippet">
                    <Marked text={hit.snippet} query={query} />
                  </span>
                )}
              </span>
            </button>
          ))}
          {results.length === 0 && <div className="search-empty">{t("No matches")}</div>}
        </div>
      </div>
    </div>
  );
}
