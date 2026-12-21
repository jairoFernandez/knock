import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { writeClipboard } from "./clipboard";
import { t, tn, useLanguage } from "./i18n";
import DOMPurify from "dompurify";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConfirmOptions } from "./ConfirmDialog";
import {
  buildTagTree,
  filterNotes,
  listContinuation,
  noteStats,
  notesWithTags,
  relativeTime,
  tagMatches,
  toggleTask,
  uniqueName,
  validateNoteName,
  type NoteMeta,
  type NoteScope,
  type TagNode,
} from "./notesModel";
import { markdownToHtml, type ImageResolver } from "./notesMarkdown";
import { moveKanbanCard } from "./kanban";
import { IMAGE_EXTENSIONS, IMAGE_TYPES, attachmentsIn, imageMarkdown, imageType, insertBlock, tableKey } from "./notesFormat";
import { IS_MAC, NoteToolbar, actionEdit, applyEdit, type ToolbarAction } from "./NoteToolbar";
import { NoteTabsBar } from "./NoteTabsBar";
import { NoteReview, type NoteReviewData } from "./NoteReview";
import { NoteLinksPanel } from "./NoteLinksPanel";
import { NotePeek, useNotePeek } from "./NotePeek";
import { Splitter } from "./Splitter";
import { usePersistedNumber } from "./hooks";
import { NotesGraph } from "./NotesGraphView";
import { NoteExportModal } from "./NoteExportModal";
import { caretPosition, type CaretPosition } from "./caretPosition";
import { historyInput, historyKey, isTextField, selectBlock, selectParagraph, showEdit, typedEdit, type HistoryStep } from "./textEditing";
import { Marked } from "./Marked";
import { useNoteFavorites } from "./noteFavorites";
import type { NoteHit } from "./SearchPalette";
import { foldText, queryWords } from "./searchModel";
import { newHistory, recordEdit, redoEdit, undoEdit, type StepOptions, type TextHistory } from "./textHistory";
import {
  NO_TABS,
  activateTab,
  closeTab,
  currentNote,
  cycleTab,
  openInNewTab,
  openNote,
  parseTabs,
  removeNotes,
  renameNote,
  stepNote,
  visit,
  type NoteId,
  type NoteTabs,
} from "./notesTabs";
import {
  authorsLabel,
  completeRef,
  EMPTY_INDEX,
  refContext,
  resolveRef,
  sameHeading,
  suggestRefs,
  type IndexedNote,
  type NotesIndex,
  type RefContext,
  type RefSuggestion,
} from "./noteRefs";

/** A note to open, asked for from outside (the global search). */
export interface NoteRequest extends NoteId {
  /** What was searched: the note opens where it is. */
  query?: string;
}

interface Props {
  /** Open workspace, if any: enables the per-workspace section. */
  workspaceRoot: string | null;
  workspaceName?: string;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  /** Open a workspace file (request or flow) linked from a note. */
  onOpenFile?: (rel: string) => void;
  request?: NoteRequest | null;
  onRequestDone?: () => void;
}

type Layout = "edit" | "split" | "preview";
type SaveState = "saved" | "dirty" | "saving" | "error";
type PassDialog = { kind: "encrypt" } | { kind: "change" } | null;

/** How a note was when another one took its place on screen. */
interface LeftView {
  tab: number;
  layout: Layout;
  preview: number;
  editor: number;
}

interface Completion {
  ctx: RefContext;
  items: RefSuggestion[];
  active: number;
  at: CaretPosition;
}

const COMPLETION_WIDTH = 280;
const COMPLETION_HEIGHT = 220;
const AUTOSAVE_MS = 700;
const DISK_POLL_MS = 3000;
const REINDEX_MS = 1000;
const SEARCH_MS = 150;
const FOUND_MS = 1600;
const MIN_PASSPHRASE = 8;

type SidebarMode = "list" | "tags";
const SIDEBAR_MODE_KEY = "knock.notes.sidebar";
const SIDEBAR_WIDTH_KEY = "knock.notes.sidebar.width";
const SIDEBAR_HIDDEN_KEY = "knock.notes.sidebar.collapsed";
const SIDEBAR_WIDTH = 240;
const SIDEBAR_MIN = 232;
/** Narrower, its header has no room for the title. */
const SIDEBAR_ROOMY = 300;
const SIDEBAR_MAX = 560;
const TABS_KEY = "knock.notes.tabs";
const UNTAGGED = "\u0000untagged";
const PRIVATE = "\u0000private";

function storedSidebarMode(): SidebarMode {
  try {
    return localStorage.getItem(SIDEBAR_MODE_KEY) === "tags" ? "tags" : "list";
  } catch {
    return "list";
  }
}

/** Each workspace keeps its own tabs, and so do the global notes. */
const tabsKey = (root: string | null) => `${TABS_KEY}:${root ?? "global"}`;

function storedTabs(root: string | null): NoteTabs {
  try {
    return parseTabs(localStorage.getItem(tabsKey(root)));
  } catch {
    return NO_TABS;
  }
}

/** Tree pruned to the tags whose path contains `q`, and their ancestors. */
function pruneTags(nodes: TagNode<IndexedNote>[], q: string): TagNode<IndexedNote>[] {
  if (!q) return nodes;
  return nodes.flatMap((n) => {
    if (n.path.includes(q)) return [n];
    const children = pruneTags(n.children, q);
    return children.length ? [{ ...n, children, notes: [] }] : [];
  });
}

const keyOf = (s: NoteId) => `${s.scope}\u0000${s.name}`;

// DOMPurify's default list plus blob:, the URLs of images loaded from the
// notes' attachments folder.
const SAFE_URI = /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|matrix|blob):|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i;

const isImagePath = (path: string) => !!imageType(path);

function renderMarkdown(src: string, index: NotesIndex, from: NoteScope, images?: ImageResolver): string {
  const html = markdownToHtml(src, (inner) => resolveRef(index, from, inner).kind, images);
  // Task checkboxes come out disabled, and disabled inputs get no clicks:
  // enable them so they can be ticked from the preview (see onPreviewClick).
  return DOMPurify.sanitize(html, { ALLOWED_URI_REGEXP: SAFE_URI })
    .replace(/<input ([^>]*?)disabled="" ([^>]*?type="checkbox")/g, "<input $1$2")
    .replace(/(data-secret-action="reveal">)Show</g, `$1${t("Show")}<`)
    .replace(/(data-(?:secret|code)-action="copy">)Copy</g, `$1${t("Copy")}<`);
}

function fileBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("could not read the image"));
    reader.readAsDataURL(file);
  });
}

function sameList(a: readonly NoteMeta[], b: readonly NoteMeta[]): boolean {
  return (
    a.length === b.length &&
    a.every((n, i) => n.name === b[i].name && n.modified === b[i].modified && n.encrypted === b[i].encrypted)
  );
}

function errText(e: unknown): string {
  return typeof e === "string" ? e : e instanceof Error ? e.message : String(e);
}

const LOCK_ICON = (
  <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden>
    <rect x="3" y="7" width="10" height="7" rx="1.5" stroke="currentColor" strokeWidth="1.4" />
    <path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" stroke="currentColor" strokeWidth="1.4" />
  </svg>
);

export function NotesView({ workspaceRoot, workspaceName, confirm, onOpenFile, request, onRequestDone }: Props) {
  const [lists, setLists] = useState<Record<NoteScope, NoteMeta[]>>({ global: [], workspace: [] });
  const [index, setIndex] = useState<NotesIndex>(EMPTY_INDEX);
  const [query, setQuery] = useState("");
  /** Notes with the query in their text, by `keyOf`. */
  const [hits, setHits] = useState<ReadonlyMap<string, NoteHit>>(() => new Map());
  const favorites = useNoteFavorites(workspaceRoot);
  const [sideMode, setSideMode] = useState<SidebarMode>(storedSidebarMode);
  const [sideWidth, setSideWidth] = usePersistedNumber(SIDEBAR_WIDTH_KEY, SIDEBAR_WIDTH);
  const [sideHidden, setSideHidden] = usePersistedNumber(SIDEBAR_HIDDEN_KEY, 0);
  const [tagFilter, setTagFilter] = useState<string[]>([]);
  const [openTags, setOpenTags] = useState<ReadonlySet<string>>(() => new Set());
  const [tabs, setTabs] = useState(() => storedTabs(workspaceRoot));
  const selected = currentNote(tabs);
  const [content, setContent] = useState("");
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(false);
  const [unlockPass, setUnlockPass] = useState("");
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<SaveState>("saved");
  const [error, setError] = useState<string | null>(null);
  // Every note opens in preview: secrets stay masked until you choose to edit,
  // so nothing leaks while sharing the screen.
  const [layout, setLayout] = useState<Layout>("preview");
  const [conflict, setConflict] = useState(false);
  const [completion, setCompletion] = useState<Completion | null>(null);
  const [nameDraft, setNameDraft] = useState(selected?.name ?? "");
  const [passDialog, setPassDialog] = useState<PassDialog>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [graphOpen, setGraphOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState<"note" | "all" | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [imagesVersion, setImagesVersion] = useState(0);
  const [dropping, setDropping] = useState(false);

  // Passphrases of notes unlocked in this session. Never persisted; dropped on
  // Lock and when the view unmounts.
  const passes = useRef(new Map<string, string>());
  const savedRef = useRef("");
  const contentRef = useRef("");
  const tabsRef = useRef(tabs);
  const tabsRoot = useRef(workspaceRoot);
  const selectedRef = useRef(selected);
  const lockedRef = useRef(false);
  const saveChain = useRef<Promise<void>>(Promise.resolve());
  const editorRef = useRef<HTMLTextAreaElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const loadingRef = useRef(0);
  /** Only the last note asked for is shown. */
  const loadTurn = useRef(0);
  const histories = useRef(new Map<string, TextHistory>());
  const leftViews = useRef(new Map<string, LeftView>());
  const pendingScroll = useRef<{ key: string; preview: number; editor: number } | null>(null);
  /** The open note is being renamed, removed or re-encrypted. */
  const busyRef = useRef(false);
  const conflictRef = useRef<"pending" | "overwrite" | null>(null);
  const pendingFind = useRef<{ key: string; query: string } | null>(null);
  const pendingHeading = useRef<{ key: string; heading: string } | null>(null);
  const syncingScroll = useRef(false);
  /** Attachment → blob URL ("" when it could not be read), per store. */
  const imageUrls = useRef(new Map<string, string>());
  const imagesLoading = useRef(new Set<string>());

  lockedRef.current = locked;

  // The refs change with the state, not on the next render: a save in between
  // would write the text of one note in another.
  const putContent = useCallback((text: string) => {
    contentRef.current = text;
    setContent(text);
  }, []);
  const putTabs = useCallback((next: NoteTabs) => {
    tabsRef.current = next;
    selectedRef.current = currentNote(next);
    setTabs(next);
    try {
      localStorage.setItem(tabsKey(tabsRoot.current), JSON.stringify(next));
    } catch {
      // not remembered
    }
  }, []);

  const rootArg = useCallback(
    (scope: NoteScope) => (scope === "workspace" ? workspaceRoot : null),
    [workspaceRoot],
  );
  const imageKey = useCallback(
    (scope: NoteScope, path: string) => `${scope}\u0000${rootArg(scope) ?? ""}\u0000${path}`,
    [rootArg],
  );

  const refresh = useCallback(
    async (scope: NoteScope) => {
      if (scope === "workspace" && !workspaceRoot) {
        setLists((l) => ({ ...l, workspace: [] }));
        return;
      }
      try {
        const notes = await invoke<NoteMeta[]>("notes_list", { scope, root: rootArg(scope) });
        setLists((l) => (sameList(l[scope], notes) ? l : { ...l, [scope]: notes }));
      } catch (e) {
        setError(errText(e));
      }
    },
    [rootArg, workspaceRoot],
  );

  useEffect(() => {
    void refresh("global");
  }, [refresh]);

  useEffect(() => {
    void refresh("workspace");
  }, [refresh]);

  useEffect(() => {
    if (tabsRoot.current === workspaceRoot) return;
    // After the last save of the note left open in the other workspace.
    void saveChain.current.then(() => {
      tabsRoot.current = workspaceRoot;
      histories.current.clear();
      leftViews.current.clear();
      putTabs(storedTabs(workspaceRoot));
      return showRef.current();
    });
  }, [putTabs, workspaceRoot]);

  // Any save, rename or removal changes the lists, and with them the index.
  const [indexToken, setIndexToken] = useState(0);
  useEffect(() => {
    let stale = false;
    const reload = () =>
      invoke<NotesIndex>("notes_index", { root: workspaceRoot }).then(
        (i) => {
          if (!stale) setIndex(i);
        },
        (e) => {
          if (!stale) setError(errText(e));
        },
      );
    void reload();
    // An agent logs its change right after writing the note.
    const id = window.setTimeout(reload, REINDEX_MS);
    return () => {
      stale = true;
      window.clearTimeout(id);
    };
  }, [lists, workspaceRoot, indexToken]);

  useEffect(() => {
    const q = query.trim();
    if (!q || q.startsWith("#") || sideMode !== "list") {
      setHits(new Map());
      return;
    }
    let stale = false;
    const id = window.setTimeout(() => {
      invoke<NoteHit[]>("notes_search", { root: workspaceRoot, query: q }).then(
        (found) => {
          if (!stale) setHits(new Map(found.filter((h) => h.snippet).map((h) => [keyOf(h), h])));
        },
        (e) => {
          if (!stale) setError(errText(e));
        },
      );
    }, SEARCH_MS);
    return () => {
      stale = true;
      window.clearTimeout(id);
    };
  }, [query, sideMode, lists, workspaceRoot]);

  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);

  /** Write the open note if it changed. Saves run one at a time. */
  const flush = useCallback((): Promise<void> => {
    const run = async () => {
      const sel = selectedRef.current;
      // An unresolved conflict waits for the user's choice.
      // While a note loads, the text still is the one of the note before it.
      if (!sel || lockedRef.current || loadingRef.current || conflictRef.current === "pending") return;
      const snapshot = contentRef.current;
      if (snapshot === savedRef.current) return;
      setSaveState("saving");
      try {
        const meta = await invoke<NoteMeta>("notes_save", {
          scope: sel.scope,
          root: rootArg(sel.scope),
          name: sel.name,
          content: snapshot,
          passphrase: passes.current.get(keyOf(sel)) ?? null,
          previous: conflictRef.current === "overwrite" ? null : savedRef.current,
        });
        conflictRef.current = null;
        setConflict(false);
        savedRef.current = snapshot;
        setLists((l) => ({
          ...l,
          [sel.scope]: [meta, ...l[sel.scope].filter((n) => n.name !== sel.name)],
        }));
        setSaveState(contentRef.current === snapshot ? "saved" : "dirty");
      } catch (e) {
        setSaveState("error");
        if (errText(e).includes("changed on disk")) {
          conflictRef.current = "pending";
          setConflict(true);
        } else {
          setError(errText(e));
        }
      }
    };
    saveChain.current = saveChain.current.then(run, run);
    return saveChain.current;
  }, [rootArg]);

  useEffect(() => {
    if (!selected || locked || content === savedRef.current) return;
    setSaveState("dirty");
    const t = window.setTimeout(() => void flush(), AUTOSAVE_MS);
    return () => window.clearTimeout(t);
  }, [content, selected, locked, flush]);

  // Last chance to save when the view goes away.
  useEffect(() => () => void flush(), [flush]);

  const flushRef = useRef(flush);
  flushRef.current = flush;
  const rootArgRef = useRef(rootArg);
  rootArgRef.current = rootArg;

  useEffect(() => {
    const p = passes.current;
    return () => {
      const sel = selectedRef.current;
      const text = contentRef.current;
      const root = sel ? rootArgRef.current(sel.scope) : null;
      const leave = async () => {
        await flushRef.current();
        // Edits in an unresolved conflict go to a copy instead of being lost.
        if (sel && conflictRef.current === "pending") {
          await invoke("notes_save", {
            scope: sel.scope,
            root,
            name: `${[...sel.name].slice(0, 50).join("").trim()} (conflict ${Date.now()})`,
            content: text,
            passphrase: p.get(keyOf(sel)) ?? null,
          });
        }
      };
      // The passphrases must outlive the last save, or it could not be sealed.
      void leave().catch(() => undefined).finally(() => p.clear());
    };
  }, []);

  const load = useCallback(
    async (sel: NoteId) => {
      if (!selectedRef.current || keyOf(selectedRef.current) !== keyOf(sel)) return;
      const turn = ++loadTurn.current;
      setError(null);
      conflictRef.current = null;
      setConflict(false);
      setUnlockError(null);
      setUnlockPass("");
      setLoading(true);
      loadingRef.current += 1;
      let gone = false;
      try {
        const text = await invoke<string>("notes_read", {
          scope: sel.scope,
          root: rootArg(sel.scope),
          name: sel.name,
          passphrase: passes.current.get(keyOf(sel)) ?? null,
        });
        if (turn !== loadTurn.current) return;
        savedRef.current = text;
        putContent(text);
        setLocked(false);
        setSaveState("saved");
      } catch (e) {
        if (turn !== loadTurn.current) return;
        const msg = errText(e);
        savedRef.current = "";
        putContent("");
        if (msg.includes("passphrase required") || msg.includes("decryption failed")) {
          passes.current.delete(keyOf(sel));
          setLocked(true);
          setLayout("preview");
        } else {
          gone = msg.includes("not found");
          setError(msg);
        }
      } finally {
        loadingRef.current -= 1;
        if (turn === loadTurn.current) setLoading(false);
      }
      if (gone) await forgetRef.current((n) => keyOf(n) === keyOf(sel));
    },
    [putContent, rootArg],
  );

  /** Shows the note the tabs say, once they have changed. */
  async function show(initialLayout: Layout = "preview", scroll?: { preview: number; editor: number }) {
    const sel = selectedRef.current;
    setMenuOpen(false);
    setLayout(initialLayout);
    setNameDraft(sel?.name ?? "");
    if (sel) {
      pendingScroll.current = { key: keyOf(sel), preview: scroll?.preview ?? 0, editor: scroll?.editor ?? 0 };
      await load(sel);
      return;
    }
    loadTurn.current += 1;
    savedRef.current = "";
    conflictRef.current = null;
    setConflict(false);
    setLoading(false);
    setLocked(false);
    putContent("");
  }

  const showRef = useRef(show);
  showRef.current = show;

  /** Takes notes that no longer exist out of the tabs. */
  async function forget(gone: (n: NoteId) => boolean) {
    const sel = selectedRef.current;
    putTabs(removeNotes(tabsRef.current, gone));
    if (sel && gone(sel)) await show();
  }
  const forgetRef = useRef(forget);
  forgetRef.current = forget;

  // The notes left open the last time.
  useEffect(() => {
    void showRef.current();
  }, []);

  /** Bring the open note up to date with the disk, unless it has edits. */
  const syncOpen = useCallback((): Promise<void> => {
    const run = async () => {
      const sel = selectedRef.current;
      const idle = () =>
        selectedRef.current === sel &&
        !lockedRef.current &&
        !busyRef.current &&
        loadingRef.current === 0 &&
        conflictRef.current === null &&
        contentRef.current === savedRef.current;
      // Reading an encrypted note is costly, and only this app writes them.
      if (!sel || !idle() || passes.current.has(keyOf(sel))) return;
      try {
        const text = await invoke<string>("notes_read", {
          scope: sel.scope,
          root: rootArg(sel.scope),
          name: sel.name,
          passphrase: null,
        });
        if (!idle() || text === savedRef.current) return;
        savedRef.current = text;
        putContent(text);
      } catch (e) {
        if (!idle()) return;
        if (errText(e).includes("not found")) await forgetRef.current((n) => keyOf(n) === keyOf(sel));
        else if (errText(e).includes("passphrase required")) await load(sel);
      }
    };
    // In line with the saves, so it never applies a text older than one.
    saveChain.current = saveChain.current.then(run, run);
    return saveChain.current;
  }, [load, putContent, rootArg]);

  useEffect(() => {
    const sync = () => {
      if (document.hidden) return;
      void refresh("global");
      void refresh("workspace");
      void syncOpen();
    };
    const id = window.setInterval(sync, DISK_POLL_MS);
    window.addEventListener("focus", sync);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", sync);
    };
  }, [refresh, syncOpen]);

  /** Changes the tabs and shows the note they end up on, saving the open one
   *  before. `back`: to where that note was left, not to its start. */
  async function go(change: (t: NoteTabs) => NoteTabs, opts: { layout?: Layout; back?: boolean } = {}) {
    const from = selectedRef.current;
    const to = currentNote(change(tabsRef.current));
    if (from && to && keyOf(from) === keyOf(to)) {
      putTabs(change(tabsRef.current));
      return;
    }
    await flush();
    // Leaving would drop the edits: the conflict has to be resolved first.
    if (conflictRef.current === "pending") return;
    const left = tabsRef.current.active;
    if (selectedRef.current && !loadingRef.current) {
      leftViews.current.set(keyOf(selectedRef.current), {
        tab: left,
        layout,
        preview: previewRef.current?.scrollTop ?? 0,
        editor: editorRef.current?.scrollTop ?? 0,
      });
    }
    putTabs(change(tabsRef.current));
    const sel = selectedRef.current;
    const view = sel ? leftViews.current.get(keyOf(sel)) : undefined;
    const switched = tabsRef.current.active !== left;
    // Only a tab keeps its note as it was, open for editing included.
    const kept = switched && view?.tab === tabsRef.current.active ? view.layout : undefined;
    await show(opts.layout ?? kept, switched || opts.back ? view : undefined);
  }

  /** With a `find`, at the part of the note that has those words. */
  async function open(sel: NoteId, newTab = false, find?: string) {
    const here = selectedRef.current && keyOf(selectedRef.current) === keyOf(sel);
    if (here && !newTab && find && !loadingRef.current) {
      scrollToText(find);
      return;
    }
    pendingFind.current = find ? { key: keyOf(sel), query: find } : null;
    await go((t) => (newTab ? openInNewTab(t, sel) : openNote(t, sel)));
  }
  const step = (delta: number) => go((t) => stepNote(t, delta), { back: true });
  const newTab = () => go((t) => openInNewTab(t, null));

  /** Handlers of whatever opens a note: ⌘/Ctrl or the middle button, in a new tab. */
  const opens = (sel: NoteId, find?: string) => ({
    onClick: (e: React.MouseEvent) => void open(sel, e.metaKey || e.ctrlKey, find),
    onMouseUp: (e: React.MouseEvent) => {
      if (e.button === 1) void open(sel, true, find);
    },
  });
  const openHint = t("{key}-click opens it in a new tab", { key: IS_MAC ? "⌘" : "Ctrl" });

  // The swap to the tabs of another workspace goes first (see above).
  const requestRef = useRef<NoteRequest | null>(null);
  useEffect(() => {
    if (!request || requestRef.current === request) return;
    requestRef.current = request;
    onRequestDone?.();
    setGraphOpen(false);
    void saveChain.current.then(() => open({ scope: request.scope, name: request.name }, false, request.query));
  });

  async function resolveConflict(keep: "mine" | "disk") {
    const sel = selectedRef.current;
    if (!sel) return;
    if (keep === "mine") {
      const notes = await invoke<NoteMeta[]>("notes_list", { scope: sel.scope, root: rootArg(sel.scope) });
      if (notes.some((n) => n.name === sel.name && n.encrypted) && !passes.current.has(keyOf(sel))) {
        setError(t("The note on disk is now encrypted; load it and unlock it to edit."));
        return;
      }
      conflictRef.current = "overwrite";
      setConflict(false);
      await flush();
      return;
    }
    try {
      const notes = await invoke<NoteMeta[]>("notes_list", { scope: sel.scope, root: rootArg(sel.scope) });
      setLists((l) => ({ ...l, [sel.scope]: notes }));
      const meta = notes.find((n) => n.name === sel.name);
      if (meta) {
        await load(sel);
      } else {
        await forget((n) => keyOf(n) === keyOf(sel));
      }
    } catch (e) {
      setError(errText(e));
    }
  }

  async function createNote(scope: NoteScope, wanted?: string) {
    const name = wanted ?? uniqueName("Untitled", lists[scope].map((n) => n.name));
    const invalid = validateNoteName(name);
    if (invalid) {
      setError(t(invalid));
      return;
    }
    if (scope === "workspace" && !workspaceRoot) {
      setError(t("Open a workspace to create workspace notes"));
      return;
    }
    try {
      const meta = await invoke<NoteMeta>("notes_create", { scope, root: rootArg(scope), name });
      setLists((l) => ({ ...l, [scope]: [meta, ...l[scope]] }));
      await go((t) => visit(t, { scope, name }), { layout: "split" });
      if (wanted) return;
      window.setTimeout(() => {
        const input = document.querySelector<HTMLInputElement>(".notes-title-input");
        input?.focus();
        input?.select();
      }, 0);
    } catch (e) {
      setError(errText(e));
    }
  }

  async function unlock() {
    const sel = selectedRef.current;
    if (!sel || !unlockPass) return;
    setLoading(true);
    setUnlockError(null);
    try {
      const text = await invoke<string>("notes_read", {
        scope: sel.scope,
        root: rootArg(sel.scope),
        name: sel.name,
        passphrase: unlockPass,
      });
      if (selectedRef.current !== sel) return;
      passes.current.set(keyOf(sel), unlockPass);
      savedRef.current = text;
      putContent(text);
      setLocked(false);
      setUnlockPass("");
      setSaveState("saved");
    } catch (e) {
      const msg = errText(e);
      setUnlockError(msg.includes("decryption failed") ? t("Wrong passphrase") : msg);
    } finally {
      setLoading(false);
    }
  }

  async function lockNote() {
    const sel = selectedRef.current;
    if (!sel) return;
    await flush();
    if (conflictRef.current === "pending") return;
    passes.current.delete(keyOf(sel));
    histories.current.delete(keyOf(sel));
    leftViews.current.delete(keyOf(sel));
    savedRef.current = "";
    putContent("");
    setLocked(true);
    setLayout("preview");
    setMenuOpen(false);
  }

  /** Re-save the open note with a new passphrase (or none). */
  async function setEncryption(pass: string | null) {
    const sel = selectedRef.current;
    if (!sel) return;
    await saveChain.current;
    if (conflictRef.current === "pending") return;
    setSaveState("saving");
    busyRef.current = true;
    try {
      const meta = await invoke<NoteMeta>("notes_save", {
        scope: sel.scope,
        root: rootArg(sel.scope),
        name: sel.name,
        content: contentRef.current,
        passphrase: pass,
      });
      if (pass) passes.current.set(keyOf(sel), pass);
      else passes.current.delete(keyOf(sel));
      savedRef.current = contentRef.current;
      setLists((l) => ({
        ...l,
        [sel.scope]: [meta, ...l[sel.scope].filter((n) => n.name !== sel.name)],
      }));
      setSaveState("saved");
    } catch (e) {
      setSaveState("error");
      setError(errText(e));
    } finally {
      busyRef.current = false;
    }
  }

  async function removeEncryption() {
    setMenuOpen(false);
    const ok = await confirm({
      title: t("Remove encryption"),
      message: t("The note will be stored as plain text on disk. Anyone with access to the file can read it."),
      confirmLabel: t("Remove encryption"),
    });
    if (ok) await setEncryption(null);
  }

  async function commitRename() {
    const sel = selectedRef.current;
    const to = nameDraft.trim();
    if (!sel || to === sel.name) {
      setNameDraft(sel?.name ?? "");
      return;
    }
    const invalid = validateNoteName(to);
    if (invalid) {
      setError(t(invalid));
      setNameDraft(sel.name);
      return;
    }
    await flush();
    if (conflictRef.current === "pending") {
      setNameDraft(sel.name);
      return;
    }
    busyRef.current = true;
    try {
      const meta = await invoke<NoteMeta>("notes_rename", {
        scope: sel.scope,
        root: workspaceRoot,
        from: sel.name,
        to,
      });
      const pass = passes.current.get(keyOf(sel));
      passes.current.delete(keyOf(sel));
      const next = { scope: sel.scope, name: meta.name };
      if (pass) passes.current.set(keyOf(next), pass);
      const history = histories.current.get(keyOf(sel));
      histories.current.delete(keyOf(sel));
      if (history) histories.current.set(keyOf(next), history);
      favorites.rename(sel, meta.name);
      setLists((l) => ({
        ...l,
        [sel.scope]: [meta, ...l[sel.scope].filter((n) => n.name !== sel.name)],
      }));
      putTabs(renameNote(tabsRef.current, sel, next));
      if (selectedRef.current && keyOf(selectedRef.current) === keyOf(next)) setNameDraft(meta.name);
      setError(null);
      // The rename may have rewritten references inside this note.
      if (!meta.encrypted) await load(next);
      await refresh(sel.scope === "global" ? "workspace" : "global");
    } catch (e) {
      setError(errText(e));
      if (selectedRef.current === sel) setNameDraft(sel.name);
    } finally {
      busyRef.current = false;
    }
  }

  async function deleteNote() {
    const sel = selectedRef.current;
    if (!sel) return;
    setMenuOpen(false);
    const ok = await confirm({
      title: t("Delete note"),
      message: t('Delete "{name}"? This cannot be undone.', { name: sel.name }),
    });
    if (!ok) return;
    // A save still in flight would recreate the file after it is removed.
    await saveChain.current;
    busyRef.current = true;
    try {
      await invoke("notes_remove", { scope: sel.scope, root: rootArg(sel.scope), name: sel.name });
      passes.current.delete(keyOf(sel));
      histories.current.delete(keyOf(sel));
      leftViews.current.delete(keyOf(sel));
      favorites.drop(sel);
      setLists((l) => ({ ...l, [sel.scope]: l[sel.scope].filter((n) => n.name !== sel.name) }));
      await forget((n) => keyOf(n) === keyOf(sel));
    } catch (e) {
      setError(errText(e));
    } finally {
      busyRef.current = false;
    }
  }

  const selectedMeta = selected
    ? lists[selected.scope].find((n) => n.name === selected.name) ?? null
    : null;
  const encrypted = selectedMeta?.encrypted ?? false;
  const selectedPending = encrypted
    ? null
    : index.notes.find((n) => n.scope === selected?.scope && n.name === selected?.name)?.pending;

  const language = useLanguage();
  const html = useMemo(() => {
    if (layout === "edit" || locked) return "";
    const scope = selected?.scope ?? "global";
    const images: ImageResolver = (path) => imageUrls.current.get(imageKey(scope, path)) ?? null;
    return renderMarkdown(content, index, scope, images);
    // language: the preview's buttons are translated into the HTML.
    // imagesVersion: an image finished loading.
  }, [content, layout, locked, index, selected?.scope, language, imagesVersion, imageKey]);

  const loadImages = useCallback((markdown: string, scope: NoteScope) => {
    for (const path of attachmentsIn(markdown)) {
      const key = imageKey(scope, path);
      if (imageUrls.current.has(key) || imagesLoading.current.has(key)) continue;
      imagesLoading.current.add(key);
      void invoke<ArrayBuffer>("notes_attachment_read", { scope, root: rootArg(scope), path })
        .then((buf) => URL.createObjectURL(new Blob([buf], { type: imageType(path) })))
        .catch(() => "")
        .then((url) => {
          imageUrls.current.set(key, url);
          imagesLoading.current.delete(key);
          setImagesVersion((v) => v + 1);
        });
    }
  }, [imageKey, rootArg]);

  useEffect(() => {
    if (selected && !locked && layout !== "edit") loadImages(content, selected.scope);
  }, [content, selected, locked, layout, loadImages]);

  useEffect(() => {
    const urls = imageUrls.current;
    return () => {
      for (const url of urls.values()) if (url) URL.revokeObjectURL(url);
      urls.clear();
    };
  }, []);

  useEffect(() => {
    const pending = pendingScroll.current;
    if (!pending || loading || !selected) return;
    if (pending.key === keyOf(selected)) {
      if (previewRef.current) previewRef.current.scrollTop = pending.preview;
      if (editorRef.current) editorRef.current.scrollTop = pending.editor;
    }
    pendingScroll.current = null;
  }, [html, loading, selected]);

  useEffect(() => {
    const pending = pendingHeading.current;
    if (!pending || loading || !html || !selected) return;
    if (pending.key === keyOf(selected)) scrollToHeading(pending.heading);
    pendingHeading.current = null;
  }, [html, loading, selected]);

  useEffect(() => {
    const pending = pendingFind.current;
    if (!pending || loading || !html || !selected) return;
    if (pending.key === keyOf(selected)) scrollToText(pending.query);
    pendingFind.current = null;
  }, [html, loading, selected]);

  const stats = useMemo(() => noteStats(content), [content]);

  useEffect(() => setCompletion(null), [selected, layout, locked]);

  /** Every change the user makes to the open note goes through here. */
  function edit(next: string, opts?: StepOptions) {
    const sel = selectedRef.current;
    if (!sel || lockedRef.current || loadingRef.current) return;
    const key = keyOf(sel);
    const history = histories.current.get(key) ?? newHistory();
    histories.current.set(key, history);
    recordEdit(history, contentRef.current, next, opts);
    putContent(next);
  }

  function stepHistory(which: HistoryStep) {
    const sel = selectedRef.current;
    const history = sel && histories.current.get(keyOf(sel));
    if (!history || lockedRef.current || loadingRef.current) return;
    const change = (which === "undo" ? undoEdit : redoEdit)(history, contentRef.current);
    if (!change) return;
    if (editorRef.current) showEdit(editorRef.current, change);
    setCompletion(null);
    putContent(change.value);
  }

  function onViewKey(e: KeyboardEvent) {
    if (e.defaultPrevented || e.isComposing || graphOpen || document.querySelector(".modal-backdrop, .mdfile")) return;
    const target = e.target as HTMLElement;
    // The rail keeps the focus after opening the notes from it.
    if (target !== document.body && !target.closest?.(".notes-view, .rail")) return;
    const history = historyKey(e);
    if (history) {
      // The other fields (name, search) undo by themselves.
      if (isTextField(target) && target !== editorRef.current) return;
      e.preventDefault();
      stepHistory(history);
      return;
    }
    const mod = IS_MAC ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey && !e.altKey;
    const key = e.key.toLowerCase();
    const alone = !e.shiftKey && !e.ctrlKey && !e.metaKey;
    let run: (() => Promise<void>) | null = null;
    if (IS_MAC ? mod && key === "[" : e.altKey && alone && key === "arrowleft") run = () => step(-1);
    else if (IS_MAC ? mod && key === "]" : e.altKey && alone && key === "arrowright") run = () => step(1);
    else if (e.ctrlKey && !e.altKey && !e.metaKey && key === "tab") run = () => go((t) => cycleTab(t, e.shiftKey ? -1 : 1));
    else if (mod && !e.shiftKey && !e.altKey && key === "t") run = newTab;
    else if (mod && e.shiftKey && !e.altKey && key === "b") run = async () => setSideHidden(sideHidden ? 0 : 1);
    else if (mod && !e.shiftKey && !e.altKey && key === "w" && tabsRef.current.tabs.length) {
      run = () => go((t) => closeTab(t, t.active));
    }
    if (!run) return;
    e.preventDefault();
    void run();
  }
  const onViewKeyRef = useRef(onViewKey);
  onViewKeyRef.current = onViewKey;
  const stepHistoryRef = useRef(stepHistory);
  stepHistoryRef.current = stepHistory;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => onViewKeyRef.current(e);
    const onInput = (e: InputEvent) => {
      const which = historyInput(e);
      if (!which || e.target !== editorRef.current) return;
      e.preventDefault();
      stepHistoryRef.current(which);
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeinput", onInput);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeinput", onInput);
    };
  }, []);

  function updateCompletion(ta: HTMLTextAreaElement) {
    const sel = selectedRef.current;
    const ctx = ta.selectionStart === ta.selectionEnd ? refContext(ta.value, ta.selectionStart) : null;
    if (!sel || !ctx) {
      setCompletion(null);
      return;
    }
    const ownHeadings = index.notes.find((n) => n.scope === sel.scope && n.name === sel.name)?.headings;
    const items = suggestRefs(index, sel.scope, ctx.query, ownHeadings);
    if (!items.length) {
      setCompletion(null);
      return;
    }
    const at = caretPosition(ta, ctx.start);
    setCompletion((c) => ({
      ctx,
      items,
      at,
      active: c && c.ctx.start === ctx.start && c.ctx.query === ctx.query ? Math.min(c.active, items.length - 1) : 0,
    }));
  }

  function acceptCompletion(item: RefSuggestion) {
    const ta = editorRef.current;
    if (!ta || !completion) return;
    const ref = completeRef(ta.value, ta.selectionStart, completion.ctx, item.insert);
    ta.setRangeText(ref.text, ref.start, ref.end, "end");
    edit(ta.value);
    setCompletion(null);
    ta.focus();
  }

  function onCompletionKey(e: React.KeyboardEvent<HTMLTextAreaElement>): boolean {
    if (!completion || e.nativeEvent.isComposing) return false;
    const { items, active } = completion;
    switch (e.key) {
      case "ArrowDown":
      case "ArrowUp": {
        const step = e.key === "ArrowDown" ? 1 : items.length - 1;
        setCompletion({ ...completion, active: (active + step) % items.length });
        break;
      }
      case "Enter":
      case "Tab":
        if (e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
        acceptCompletion(items[active]);
        break;
      case "Escape":
        setCompletion(null);
        break;
      default:
        return false;
    }
    e.preventDefault();
    return true;
  }

  function onEditorKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (onCompletionKey(e)) return;
    const ta = e.currentTarget;
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      void flush();
      return;
    }
    const shortcut: Record<string, ToolbarAction> = { b: "bold", i: "italic", k: "link", e: "code" };
    if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && shortcut[e.key.toLowerCase()]) {
      e.preventDefault();
      runAction(shortcut[e.key.toLowerCase()]);
      return;
    }
    const tableMove =
      e.metaKey || e.ctrlKey || e.altKey || e.nativeEvent.isComposing
        ? null
        : e.key === "Tab"
          ? e.shiftKey
            ? "prev"
            : "next"
          : e.key === "Enter" && !e.shiftKey
            ? "newRow"
            : null;
    if (tableMove) {
      const move = tableKey(ta.value, ta.selectionStart, tableMove);
      if (move) {
        e.preventDefault();
        applyEdit(ta, move, edit);
        return;
      }
    }
    if (e.key === "Tab" && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      const { selectionStart: s, selectionEnd: end, value } = ta;
      const lineStart = value.lastIndexOf("\n", s - 1) + 1;
      if (e.shiftKey) {
        const line = value.slice(lineStart);
        const strip = line.startsWith("  ") ? 2 : line.startsWith(" ") ? 1 : 0;
        if (!strip) return;
        ta.setRangeText("", lineStart, lineStart + strip, "preserve");
        ta.setSelectionRange(Math.max(lineStart, s - strip), Math.max(lineStart, end - strip));
      } else if (s === end) {
        ta.setRangeText("  ", s, end, "end");
      } else {
        ta.setRangeText("  ", lineStart, lineStart, "preserve");
        ta.setSelectionRange(s + 2, end + 2);
      }
      edit(ta.value);
      return;
    }
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.nativeEvent.isComposing) {
      const { selectionStart: s, selectionEnd: end, value } = ta;
      if (s !== end) return;
      const lineStart = value.lastIndexOf("\n", s - 1) + 1;
      const lineEnd = value.indexOf("\n", s);
      if (lineEnd !== -1 && lineEnd !== s) return;
      const cont = listContinuation(value.slice(lineStart, s));
      if (!cont) return;
      e.preventDefault();
      if ("clear" in cont) {
        ta.setRangeText("", lineStart, s, "end");
      } else {
        ta.setRangeText(`\n${cont.prefix}`, s, s, "end");
      }
      edit(ta.value);
    }
  }

  function runAction(action: ToolbarAction) {
    const ta = editorRef.current;
    if (!ta) return;
    applyEdit(ta, actionEdit(action, ta.value, ta.selectionStart, ta.selectionEnd), edit);
  }

  const imagesBlocked = encrypted
    ? t("Encrypted notes can't hold images: the attachments folder is not encrypted.")
    : undefined;

  /** Stores the images and writes them into the note: at the caret while
   *  editing, at the end otherwise. */
  async function addImages(items: ({ path: string } | { file: File })[]) {
    const sel = selectedRef.current;
    if (!sel || lockedRef.current || !items.length) return;
    if (imagesBlocked) {
      setError(imagesBlocked);
      return;
    }
    const lines: string[] = [];
    for (const item of items) {
      try {
        if ("path" in item) {
          const path = await invoke<string>("notes_attachment_import", {
            scope: sel.scope,
            root: rootArg(sel.scope),
            path: item.path,
          });
          lines.push(imageMarkdown(path, item.path.split(/[\\/]/).pop() ?? "image"));
        } else {
          const ext = Object.keys(IMAGE_TYPES).find((k) => IMAGE_TYPES[k] === item.file.type) ?? "png";
          const data = await fileBase64(item.file);
          const path = await invoke<string>("notes_attachment_save", {
            scope: sel.scope,
            root: rootArg(sel.scope),
            label: sel.name,
            ext,
            data,
          });
          lines.push(imageMarkdown(path, item.file.name && item.file.name !== "image.png" ? item.file.name : sel.name));
        }
      } catch (e) {
        setError(errText(e));
      }
    }
    if (!lines.length || selectedRef.current !== sel) return;
    const text = lines.join("\n");
    const ta = editorRef.current;
    if (ta) applyEdit(ta, insertBlock(ta.value, ta.selectionEnd, text), edit);
    else edit(insertBlock(contentRef.current, contentRef.current.length, text).value);
  }

  async function pickImages() {
    const picked = await openDialog({
      multiple: true,
      title: t("Add images to the note"),
      filters: [{ name: t("Images"), extensions: IMAGE_EXTENSIONS }],
    });
    const paths = picked === null ? [] : Array.isArray(picked) ? picked : [picked];
    await addImages(paths.map((path) => ({ path })));
  }

  function onEditorPaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    e.preventDefault();
    void addImages(files.map((file) => ({ file })));
  }

  // Files dropped from the system arrive as paths through Tauri, not as DOM
  // drop events.
  const addImagesRef = useRef(addImages);
  addImagesRef.current = addImages;
  const canDrop = !!selected && !locked && !graphOpen;
  useEffect(() => {
    if (!canDrop) return;
    let unlisten: (() => void) | undefined;
    let gone = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const p = event.payload;
        if (p.type === "enter") setDropping(p.paths.some(isImagePath));
        else if (p.type === "leave") setDropping(false);
        else if (p.type === "drop") {
          setDropping(false);
          void addImagesRef.current(p.paths.filter(isImagePath).map((path) => ({ path })));
        }
      })
      .then((fn) => (gone ? fn() : (unlisten = fn)));
    return () => {
      gone = true;
      unlisten?.();
      setDropping(false);
    };
  }, [canDrop]);

  function scrollToHeading(heading: string) {
    const found = Array.from(previewRef.current?.querySelectorAll("h1,h2,h3,h4,h5,h6") ?? []).find((h) =>
      sameHeading(heading, h.textContent ?? ""),
    );
    found?.scrollIntoView({ block: "start" });
  }

  /** Brings to sight the block of the preview with most words of the query. */
  function scrollToText(text: string) {
    const words = queryWords(text);
    const blocks = Array.from(previewRef.current?.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, pre, td, th") ?? []);
    const found = blocks.map((b) => {
      const content = foldText(b.textContent ?? "");
      return words.filter((w) => content.includes(w)).length;
    });
    const most = Math.max(0, ...found);
    if (!most) return;
    const best = blocks.filter((_, i) => found[i] === most);
    // The innermost: an item also has the text of those nested in it.
    const el = best.reduce((a, b) => (a.contains(b) ? b : a));
    el.scrollIntoView({ block: "center" });
    el.classList.add("note-found");
    window.setTimeout(() => el.classList.remove("note-found"), FOUND_MS);
  }

  async function followRef(inner: string, inNewTab = false) {
    const sel = selectedRef.current;
    if (!sel) return;
    const ref = resolveRef(index, sel.scope, inner);
    switch (ref.kind) {
      case "self":
        scrollToHeading(ref.heading);
        return;
      case "note":
        if (ref.scope === sel.scope && ref.name === sel.name) {
          if (ref.heading) scrollToHeading(ref.heading);
          return;
        }
        pendingHeading.current = ref.heading ? { key: keyOf(ref), heading: ref.heading } : null;
        await go((t) => (inNewTab ? openInNewTab : visit)(t, { scope: ref.scope, name: ref.name }));
        return;
      case "request":
      case "flow":
        await flush();
        if (conflictRef.current !== "pending") onOpenFile?.(ref.path);
        return;
      case "broken":
        if (ref.create) await createNote(ref.create.scope, ref.create.name);
        else setError(t("Nothing to open for [[{inner}]]", { inner }));
    }
  }

  const {
    peek,
    events: peekEvents,
    keep: keepPeek,
    leave: leavePeek,
    close: closePeek,
  } = useNotePeek(
    (inner) => {
      const ref = selected && resolveRef(index, selected.scope, inner);
      if (ref?.kind !== "note" || keyOf(ref) === keyOf(selected!)) return null;
      return { note: { scope: ref.scope, name: ref.name }, heading: ref.heading };
    },
    (inner) => void followRef(inner, true),
  );
  useEffect(closePeek, [selected, layout, graphOpen, closePeek]);
  const renderPeek = useCallback(
    (markdown: string, note: NoteId) =>
      renderMarkdown(markdown, index, note.scope, (path) => imageUrls.current.get(imageKey(note.scope, path)) ?? null),
    // imagesVersion: an image finished loading.
    [index, imageKey, imagesVersion, language],
  );

  async function setRelations(relations: string[]) {
    const sel = selectedRef.current;
    if (!sel) return;
    try {
      await invoke("notes_relations_set", { scope: sel.scope, root: rootArg(sel.scope), name: sel.name, relations });
      setIndexToken((t) => t + 1);
    } catch (e) {
      setError(errText(e));
      throw e;
    }
  }

  async function approve(upto: number) {
    const sel = selectedRef.current;
    if (!sel) return;
    try {
      await invoke("notes_approve", { scope: sel.scope, root: rootArg(sel.scope), name: sel.name, upto });
    } catch (e) {
      const changed = errText(e).includes("changed on disk");
      setError(changed ? t("An agent changed this note again: look at the new changes first.") : errText(e));
    }
    setIndexToken((t) => t + 1);
  }

  async function discard() {
    const sel = selectedRef.current;
    if (!sel) return;
    await flush();
    if (conflictRef.current === "pending") return;
    const target = { scope: sel.scope, root: rootArg(sel.scope), name: sel.name };
    try {
      const review = await invoke<NoteReviewData>("notes_review", target);
      const yours = review.editedSince ? t(" Your own edits made after the agent's are undone too.") : "";
      const ok = await confirm({
        title: t("Discard agent changes"),
        message:
          (review.base === null
            ? t('"{name}" was created by an agent: it will be deleted.', { name: sel.name })
            : t('"{name}" goes back to how it was before the agent changed it.', { name: sel.name })) + yours,
        confirmLabel: review.base === null ? t("Delete note") : t("Discard changes"),
      });
      if (!ok || selectedRef.current !== sel) return;
      await flush();
      busyRef.current = true;
      try {
        await invoke("notes_discard", { ...target, upto: review.upto, expected: review.current });
      } finally {
        busyRef.current = false;
      }
      await refresh(sel.scope);
      if (review.base === null) {
        await forget((n) => keyOf(n) === keyOf(sel));
      } else {
        await load(sel);
      }
    } catch (e) {
      const changed = errText(e).includes("changed on disk");
      setError(changed ? t("The note changed meanwhile: look at the new changes first.") : errText(e));
    }
    setIndexToken((t) => t + 1);
  }

  function flashLabel(btn: HTMLElement, text: string) {
    const original = btn.dataset.label ?? btn.textContent ?? "";
    btn.dataset.label = original;
    btn.textContent = text;
    window.setTimeout(() => {
      if (btn.isConnected) btn.textContent = original;
    }, 1200);
  }

  async function copyText(btn: HTMLElement, text: string) {
    try {
      await writeClipboard(text);
      flashLabel(btn, t("Copied"));
    } catch {
      flashLabel(btn, t("Failed"));
    }
  }

  function onPreviewClick(e: React.MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    const secretBtn = target.closest<HTMLElement>("[data-secret-action]");
    if (secretBtn) {
      e.preventDefault();
      const secret = secretBtn.closest<HTMLElement>(".note-secret");
      const value = secret?.querySelector(".note-secret-value")?.textContent ?? "";
      if (secretBtn.dataset.secretAction === "copy") {
        void copyText(secretBtn, value);
      } else if (secret) {
        const revealed = secret.classList.toggle("revealed");
        secretBtn.textContent = revealed ? t("Hide") : t("Show");
      }
      return;
    }
    const tag = target.closest<HTMLElement>("[data-note-tag]");
    if (tag) {
      e.preventDefault();
      showTag(tag.dataset.noteTag ?? "");
      return;
    }
    const ref = target.closest<HTMLElement>("[data-note-ref]");
    if (ref) {
      e.preventDefault();
      void followRef(ref.dataset.noteRef ?? "", e.metaKey || e.ctrlKey);
      return;
    }
    const codeBtn = target.closest<HTMLElement>("[data-code-action]");
    if (codeBtn) {
      e.preventDefault();
      const code = codeBtn.closest(".note-code")?.querySelector("pre code")?.textContent ?? "";
      void copyText(codeBtn, code.replace(/\n$/, ""));
      return;
    }
    const kbMove = target.closest<HTMLElement>("[data-kanban-move]");
    if (kbMove) {
      e.preventDefault();
      const board = kbMove.closest<HTMLElement>("[data-kanban]");
      const card = kbMove.closest<HTMLElement>("[data-kb-card]");
      if (board && card) {
        const step = kbMove.dataset.kanbanMove === "1" ? 1 : -1;
        edit(moveKanbanCard(contentRef.current, board.dataset.kanban ?? "", Number(card.dataset.kbCol), Number(card.dataset.kbCard), step));
      }
      return;
    }
    if (target instanceof HTMLInputElement && target.type === "checkbox") {
      e.preventDefault();
      const boxes = Array.from(previewRef.current?.querySelectorAll('input[type="checkbox"]') ?? []);
      const idx = boxes.indexOf(target);
      if (idx >= 0) edit(toggleTask(contentRef.current, idx));
      return;
    }
    const link = target.closest("a");
    if (link) {
      e.preventDefault();
      const href = link.getAttribute("href") ?? "";
      if (href.startsWith("#")) {
        const id = decodeURIComponent(href.slice(1));
        previewRef.current?.querySelector(`[id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "start" });
      } else if (/^(https?:|mailto:)/i.test(href)) {
        invoke("open_url", { url: href }).catch(() => undefined);
      }
    }
  }

  function syncScroll(from: HTMLElement | null, to: HTMLElement | null) {
    if (!from || !to || layout !== "split") return;
    if (syncingScroll.current) {
      syncingScroll.current = false;
      return;
    }
    const max = from.scrollHeight - from.clientHeight;
    const ratio = max > 0 ? from.scrollTop / max : 0;
    syncingScroll.current = true;
    to.scrollTop = ratio * (to.scrollHeight - to.clientHeight);
  }

  const ago = (ms: number) => {
    const rel = relativeTime(ms, now);
    return rel === "now" ? t("now") : rel;
  };

  const inbox = index.notes.filter((n) => n.pending);

  const scopeLabel = (scope: NoteScope) => (scope === "workspace" ? t("workspace") : t("global"));

  function renderInbox() {
    if (inbox.length === 0 || query.trim()) return null;
    return (
      <div className="notes-section notes-inbox">
        <div className="notes-section-header">
          <span className="notes-section-title">{t("Inbox")}</span>
          <span className="notes-inbox-count">{inbox.length}</span>
        </div>
        {[...inbox]
          .sort((a, b) => (b.pending?.last_at ?? 0) - (a.pending?.last_at ?? 0))
          .map((n) => (
            <button
              key={`${n.scope}:${n.name}`}
              className={`notes-item${selected?.scope === n.scope && selected.name === n.name ? " active" : ""}`}
              {...opens({ scope: n.scope, name: n.name })}
              title={n.pending ? `${scopeLabel(n.scope)} · ${authorsLabel(n.pending) === "an agent" ? t("an agent") : authorsLabel(n.pending)}` : undefined}
            >
              <span className="notes-item-name">{n.name}</span>
              <span className="notes-item-time">{n.pending && ago(n.pending.last_at)}</span>
            </button>
          ))}
      </div>
    );
  }

  function renderFavorites() {
    if (query.trim()) return null;
    const notes = (["global", "workspace"] as NoteScope[]).flatMap((scope) =>
      // One that is gone stays marked: it may be in another branch.
      favorites.names[scope].flatMap((name) => {
        const note = lists[scope].find((n) => n.name === name);
        return note ? [{ scope, name, encrypted: note.encrypted }] : [];
      }),
    );
    if (!notes.length) return null;
    return (
      <div className="notes-section">
        <div className="notes-section-header">
          <span className="notes-section-title">{t("Favorite notes")}</span>
        </div>
        {notes.map((n) => noteRow(n, 0, true))}
      </div>
    );
  }

  function renderSection(scope: NoteScope, title: string) {
    const named = filterNotes(
      lists[scope],
      query,
      (n) => index.notes.find((x) => x.scope === scope && x.name === n.name)?.tags ?? [],
    );
    const inText = lists[scope].filter((n) => hits.has(keyOf({ scope, name: n.name })) && !named.includes(n));
    const notes = [...named, ...inText];
    return (
      <div className="notes-section">
        <div className="notes-section-header">
          <span className="notes-section-title" title={scope === "workspace" ? workspaceRoot ?? "" : undefined}>
            {title}
          </span>
          <button className="notes-icon-btn" title={scope === "workspace" ? t("New workspace note") : t("New global note")} onClick={() => void createNote(scope)}>
            +
          </button>
        </div>
        {notes.length === 0 && (
          <div className="notes-empty-list">{query ? t("No matches") : t("No notes yet")}</div>
        )}
        {notes.map((n) => {
          const active = selected?.scope === scope && selected.name === n.name;
          const hit = hits.get(keyOf({ scope, name: n.name }));
          return (
            <button
              key={n.name}
              className={`notes-item${active ? " active" : ""}`}
              {...opens({ scope, name: n.name }, hit && query.trim())}
              title={`${n.name}\n${openHint}`}
            >
              <span className="notes-item-name">{n.name}</span>
              {inbox.some((x) => x.scope === scope && x.name === n.name) && (
                <span className="notes-item-dot" title={t("Agent changes to review")} />
              )}
              {n.encrypted && <span className="notes-item-lock">{LOCK_ICON}</span>}
              <span className="notes-item-time">{ago(n.modified)}</span>
              {hit?.snippet && (
                <span className="notes-item-snippet">
                  <Marked text={hit.snippet} query={query} />
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  }

  function changeSideMode(mode: SidebarMode) {
    setSideMode(mode);
    try {
      localStorage.setItem(SIDEBAR_MODE_KEY, mode);
    } catch {
      // only a convenience
    }
  }

  function showTag(tag: string) {
    const path = tag.replace(/^#/, "").toLowerCase();
    if (!path) return;
    changeSideMode("tags");
    setSideHidden(0);
    setQuery("");
    setTagFilter([path]);
  }

  function toggleTagFilter(path: string, add: boolean) {
    setTagFilter((f) => {
      if (!add) return f.length === 1 && f[0] === path ? [] : [path];
      return f.includes(path) ? f.filter((x) => x !== path) : [...f, path];
    });
  }

  function toggleOpen(key: string) {
    setOpenTags((s) => {
      const next = new Set(s);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }

  function noteRow(n: { scope: NoteScope; name: string; encrypted: boolean }, depth: number, showScope: boolean) {
    const active = selected?.scope === n.scope && selected.name === n.name;
    const modified = lists[n.scope].find((x) => x.name === n.name)?.modified;
    return (
      <button
        key={`${n.scope}:${n.name}`}
        className={`notes-item${active ? " active" : ""}`}
        style={depth ? { paddingLeft: 8 + depth * 14 } : undefined}
        {...opens({ scope: n.scope, name: n.name })}
        title={`${n.scope === "workspace" ? workspaceName || t("Workspace") : t("Global")} · ${n.name}\n${openHint}`}
      >
        <span className="notes-item-name">{n.name}</span>
        {showScope && n.scope === "workspace" && <span className="notes-item-scope">{workspaceName || t("workspace")}</span>}
        {inbox.some((x) => x.scope === n.scope && x.name === n.name) && (
          <span className="notes-item-dot" title={t("Agent changes to review")} />
        )}
        {n.encrypted && <span className="notes-item-lock">{LOCK_ICON}</span>}
        {modified !== undefined && <span className="notes-item-time">{ago(modified)}</span>}
      </button>
    );
  }

  function tagRow(node: TagNode<IndexedNote>, depth: number, forceOpen: boolean): React.ReactNode {
    const expandable = node.children.length > 0 || node.notes.length > 0;
    const isOpen = forceOpen || openTags.has(node.path);
    return (
      <div key={node.path}>
        <div className="notes-tag-row" style={{ paddingLeft: 6 + depth * 14 }}>
          <button
            className="notes-tag-caret"
            disabled={!expandable}
            onClick={() => toggleOpen(node.path)}
            aria-label={isOpen ? t("Collapse") : t("Expand")}
          >
            {expandable ? (isOpen ? "▾" : "▸") : ""}
          </button>
          <button
            className="notes-tag-name"
            onClick={(e) => toggleTagFilter(node.path, e.metaKey || e.ctrlKey || e.shiftKey)}
            title={t("Show notes with #{tag} (⌘-click to combine)", { tag: node.path })}
          >
            <span className="notes-tag-hash">#</span>
            {node.label}
          </button>
          <span className="notes-tag-count">{node.count}</span>
        </div>
        {isOpen && (
          <>
            {node.children.map((c) => tagRow(c, depth + 1, forceOpen))}
            {node.notes.map((n) => noteRow(n, depth + 1, true))}
          </>
        )}
      </div>
    );
  }

  function groupRow(key: string, label: string, notes: IndexedNote[], hint: string) {
    if (notes.length === 0) return null;
    const isOpen = openTags.has(key);
    return (
      <div key={key}>
        <div className="notes-tag-row notes-tag-group" style={{ paddingLeft: 6 }}>
          <button className="notes-tag-caret" onClick={() => toggleOpen(key)} aria-label={isOpen ? t("Collapse") : t("Expand")}>
            {isOpen ? "▾" : "▸"}
          </button>
          <button className="notes-tag-name" onClick={() => toggleOpen(key)} title={hint}>
            {label}
          </button>
          <span className="notes-tag-count">{notes.length}</span>
        </div>
        {isOpen && [...notes].sort((a, b) => a.name.localeCompare(b.name)).map((n) => noteRow(n, 1, true))}
      </div>
    );
  }

  function renderTags() {
    const q = query.trim().replace(/^#/, "").toLowerCase();
    if (tagFilter.length) {
      const matches = notesWithTags(index.notes, tagFilter).filter((n) => !q || n.name.toLowerCase().includes(q));
      const related = new Map<string, { label: string; count: number }>();
      for (const n of matches) {
        for (const t of n.tags) {
          const key = t.toLowerCase();
          if (tagFilter.some((f) => tagMatches(t, f) || tagMatches(f, t))) continue;
          const r = related.get(key) ?? { label: t, count: 0 };
          r.count++;
          related.set(key, r);
        }
      }
      const more = [...related.entries()].sort((a, b) => b[1].count - a[1].count || a[0].localeCompare(b[0])).slice(0, 12);
      return (
        <div className="notes-section">
          <div className="notes-tag-filter">
            {tagFilter.map((tag) => (
              <button key={tag} className="notes-tag-chip active" onClick={() => toggleTagFilter(tag, true)} title={t("Remove")}>
                #{tag} <span aria-hidden>×</span>
              </button>
            ))}
            <button className="notes-tag-clear" onClick={() => setTagFilter([])}>
              {t("All tags")}
            </button>
          </div>
          {more.length > 0 && (
            <div className="notes-tag-filter notes-tag-related">
              {more.map(([key, r]) => (
                <button key={key} className="notes-tag-chip" onClick={() => toggleTagFilter(key, true)} title={t("Narrow down")}>
                  + #{r.label} <span className="notes-tag-count">{r.count}</span>
                </button>
              ))}
            </div>
          )}
          {matches.length === 0 && <div className="notes-empty-list">{t("No notes with these tags")}</div>}
          {[...matches].sort((a, b) => a.name.localeCompare(b.name)).map((n) => noteRow(n, 0, true))}
        </div>
      );
    }
    const tree = pruneTags(buildTagTree(index.notes), q);
    const untagged = index.notes.filter((n) => !n.encrypted && n.tags.length === 0);
    const locked = index.notes.filter((n) => n.encrypted);
    return (
      <div className="notes-section notes-tags">
        {tree.length === 0 && (
          <div className="notes-empty-list">{q ? t("No matching tags") : t("No tags yet: write #tag in a note")}</div>
        )}
        {tree.map((n) => tagRow(n, 0, Boolean(q)))}
        {!q && (
          <div className="notes-tag-groups">
            {groupRow(UNTAGGED, t("Untagged"), untagged, t("Notes without #tags"))}
            {groupRow(PRIVATE, t("Private"), locked, t("Encrypted notes: their tags are not readable"))}
          </div>
        )}
      </div>
    );
  }

  const statusLabel =
    saveState === "saving"
      ? t("Saving…")
      : saveState === "dirty"
        ? t("Unsaved")
        : saveState === "error"
          ? t("Save failed")
          : t("Saved");

  const sideHint = `${sideHidden ? t("Show list") : t("Hide list")} (${IS_MAC ? "⌘⇧B" : "Ctrl+Shift+B"})`;
  const sideToggle = (
    <button
      className="notes-icon-btn notes-graph-btn"
      onClick={() => setSideHidden(sideHidden ? 0 : 1)}
      title={sideHint}
      aria-label={sideHint}
      aria-expanded={!sideHidden}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" aria-hidden>
        <rect x="2" y="3" width="12" height="10" rx="1.5" />
        <path d="M6.2 3v10" />
      </svg>
    </button>
  );

  return (
    <div
      className="notes-view"
      style={{ gridTemplateColumns: sideHidden ? "34px minmax(0, 1fr)" : `${sideWidth}px 4px minmax(0, 1fr)` }}
    >
      {sideHidden ? (
        <aside className="notes-sidebar collapsed">{sideToggle}</aside>
      ) : (
      <>
      <aside className="notes-sidebar">
        <div className="panel-header notes-sidebar-header">
          {sideWidth >= SIDEBAR_ROOMY && <span>{t("Notes")}</span>}
          <div className="notes-segmented notes-sidebar-mode">
            <button className={sideMode === "list" ? "active" : ""} onClick={() => changeSideMode("list")}>
              {t("List")}
            </button>
            <button className={sideMode === "tags" ? "active" : ""} onClick={() => changeSideMode("tags")}>
              {t("Tags")}
            </button>
          </div>
          <div className="notes-sidebar-tools">
            <button
              className="notes-icon-btn notes-graph-btn"
              onClick={() => setExportOpen("all")}
              title={t("Export notes")}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
                <path d="M8 2v8M4.8 6.8L8 10l3.2-3.2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M2.5 10.5v2a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
              </svg>
            </button>
            <button
              className={`notes-icon-btn notes-graph-btn${graphOpen ? " active" : ""}`}
              onClick={() => setGraphOpen((g) => !g)}
              title={t("Knowledge graph")}
              aria-pressed={graphOpen}
            >
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden>
                <circle cx="3.5" cy="4" r="1.8" stroke="currentColor" strokeWidth="1.3" />
                <circle cx="12.5" cy="3.5" r="1.8" stroke="currentColor" strokeWidth="1.3" />
                <circle cx="8" cy="12" r="2" stroke="currentColor" strokeWidth="1.3" />
                <path d="M5.2 4.6l1.9 5.6M10.9 4.6L8.9 10.2M5.3 3.9h5.4" stroke="currentColor" strokeWidth="1.3" />
              </svg>
            </button>
            {sideToggle}
          </div>
        </div>
        <div className="notes-search">
          <input
            className="kube-input"
            placeholder={sideMode === "tags" ? (tagFilter.length ? t("Filter these notes") : t("Find a tag")) : t("Search names, text or #tag")}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="notes-sections">
          {sideMode === "tags" ? (
            renderTags()
          ) : (
            <>
              {renderInbox()}
              {renderFavorites()}
              {renderSection("global", t("Global"))}
              {workspaceRoot && renderSection("workspace", workspaceName || t("Workspace"))}
            </>
          )}
        </div>
      </aside>
      <Splitter onDelta={(d) => setSideWidth(Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, sideWidth + d)))} />
      </>
      )}

      <section className="notes-main">
        {graphOpen && (
          <NotesGraph
            index={index}
            cacheKey={workspaceRoot ?? "global"}
            current={selected}
            workspaceName={workspaceName}
            onOpenNote={(scope, name) => {
              setGraphOpen(false);
              void open({ scope, name });
            }}
            onOpenTag={(tag) => {
              setGraphOpen(false);
              showTag(tag);
            }}
            onOpenFile={onOpenFile}
          />
        )}
        {!graphOpen && tabs.tabs.length > 0 && (
          <NoteTabsBar
            tabs={tabs}
            onStep={(delta) => void step(delta)}
            onActivate={(id) => void go((t) => activateTab(t, id))}
            onClose={(id) => void go((t) => closeTab(t, id))}
            onNew={() => void newTab()}
          />
        )}
        {!graphOpen && !selected && (
          <div className="notes-placeholder">
            <div>{t("Markdown notes, stored locally. Encrypt the ones that hold secrets.")}</div>
            <div className="notes-placeholder-actions">
              <button className="primary" onClick={() => void createNote("global")}>
                {t("New global note")}
              </button>
              {workspaceRoot && (
                <button onClick={() => void createNote("workspace")}>{t("New workspace note")}</button>
              )}
            </div>
          </div>
        )}

        {!graphOpen && selected && (
          <>
            <div className="notes-header">
              <input
                className="notes-title-input"
                value={nameDraft}
                onChange={(e) => setNameDraft(e.target.value)}
                onBlur={() => void commitRename()}
                onKeyDown={(e) => {
                  if (e.key === "Enter") e.currentTarget.blur();
                  if (e.key === "Escape") {
                    setNameDraft(selected.name);
                    window.setTimeout(() => editorRef.current?.focus(), 0);
                  }
                }}
                spellCheck={false}
              />
              <button
                className={`notes-icon-btn notes-star${favorites.has(selected) ? " active" : ""}`}
                onClick={() => favorites.toggle(selected)}
                title={favorites.has(selected) ? t("Remove from favorites") : t("Add to favorites")}
                aria-label={t("Favorite")}
                aria-pressed={favorites.has(selected)}
              >
                {favorites.has(selected) ? "★" : "☆"}
              </button>
              <span className={`notes-badge${encrypted ? " encrypted" : ""}`}>
                {encrypted ? (
                  <>
                    {LOCK_ICON} {t("Encrypted")}
                  </>
                ) : (
                  t("Plain text")
                )}
              </span>
              <span className="notes-scope">{selected.scope === "global" ? t("Global") : workspaceName || t("Workspace")}</span>
              <div className="notes-header-spacer" />
              <div className="notes-segmented" role="tablist">
                {(["edit", "split", "preview"] as Layout[]).map((l) => (
                  <button
                    key={l}
                    className={layout === l ? "active" : ""}
                    onClick={() => setLayout(l)}
                    disabled={locked}
                  >
                    {l === "edit" ? t("Edit") : l === "split" ? t("Split") : t("Preview")}
                  </button>
                ))}
              </div>
              <div className="notes-menu-wrap">
                <button className="notes-icon-btn" title={t("Note actions")} onClick={() => setMenuOpen((o) => !o)}>
                  ⋯
                </button>
                {menuOpen && (
                  <>
                    <div className="notes-menu-backdrop" onClick={() => setMenuOpen(false)} />
                    <div className="notes-menu">
                      <button
                        disabled={locked}
                        onClick={() => {
                          setMenuOpen(false);
                          setExportOpen("note");
                        }}
                      >
                        {t("Export…")}
                      </button>
                      {!encrypted && (
                        <button
                          onClick={() => {
                            setMenuOpen(false);
                            setPassDialog({ kind: "encrypt" });
                          }}
                        >
                          {t("Encrypt…")}
                        </button>
                      )}
                      {encrypted && !locked && (
                        <>
                          <button onClick={() => void lockNote()}>{t("Lock now")}</button>
                          <button
                            onClick={() => {
                              setMenuOpen(false);
                              setPassDialog({ kind: "change" });
                            }}
                          >
                            {t("Change passphrase…")}
                          </button>
                          <button onClick={() => void removeEncryption()}>{t("Remove encryption…")}</button>
                        </>
                      )}
                      <button className="danger-item" onClick={() => void deleteNote()}>
                        {t("Delete")}
                      </button>
                    </div>
                  </>
                )}
              </div>
            </div>

            {error && (
              <div className="notes-error" onClick={() => setError(null)}>
                {error}
              </div>
            )}

            {selectedPending && (
              <NoteReview
                scope={selected.scope}
                root={rootArg(selected.scope)}
                name={selected.name}
                pending={selectedPending}
                revision={selectedMeta?.modified ?? 0}
                now={now}
                onApprove={approve}
                onDiscard={discard}
              />
            )}

            {conflict && (
              <div className="notes-error notes-conflict">
                <span>{t("This note changed on disk (maybe an agent edited it). Your last edits are not saved.")}</span>
                <button onClick={() => void resolveConflict("disk")}>{t("Load disk version")}</button>
                <button onClick={() => void resolveConflict("mine")}>{t("Keep mine")}</button>
              </div>
            )}

            {locked ? (
              <div className="notes-locked">
                <div className="notes-locked-icon">{LOCK_ICON}</div>
                <div className="notes-locked-title">{t("This note is encrypted")}</div>
                <form
                  className="notes-unlock"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void unlock();
                  }}
                >
                  <input
                    className="kube-input"
                    type="password"
                    placeholder={t("Passphrase")}
                    value={unlockPass}
                    autoFocus
                    onChange={(e) => setUnlockPass(e.target.value)}
                  />
                  <button className="primary" type="submit" disabled={!unlockPass || loading}>
                    {loading ? t("Unlocking…") : t("Unlock")}
                  </button>
                </form>
                {unlockError && <div className="notes-unlock-error">{unlockError}</div>}
              </div>
            ) : (
              <>
              {layout !== "preview" && (
                <NoteToolbar onAction={runAction} onImage={() => void pickImages()} imageDisabled={imagesBlocked} />
              )}
              <div className={`notes-body layout-${layout}${dropping ? " dropping" : ""}`}>
                {dropping && (
                  <div className="notes-drop-hint">
                    {imagesBlocked ?? t("Drop to add the images to this note")}
                  </div>
                )}
                {layout !== "preview" && (
                  <div className="notes-editor-wrap">
                  <textarea
                    ref={editorRef}
                    className="notes-editor"
                    value={content}
                    disabled={loading}
                    placeholder={t("# Title\n\nWrite markdown here…")}
                    spellCheck={false}
                    onChange={(e) => {
                      edit(e.target.value, typedEdit(e));
                      updateCompletion(e.target);
                    }}
                    onMouseDown={selectParagraph}
                    onKeyDown={onEditorKeyDown}
                    onPaste={onEditorPaste}
                    onKeyUp={(e) => {
                      if (/^(Arrow(Left|Right)|Home|End)$/.test(e.key)) updateCompletion(e.currentTarget);
                    }}
                    onClick={(e) => updateCompletion(e.currentTarget)}
                    onBlur={() => setCompletion(null)}
                    onScroll={(e) => {
                      setCompletion(null);
                      syncScroll(e.currentTarget, previewRef.current);
                    }}
                  />
                  {completion && (
                    <CompletionList
                      completion={completion}
                      editor={editorRef.current}
                      onPick={acceptCompletion}
                    />
                  )}
                  </div>
                )}
                {layout !== "edit" && (
                  <div
                    ref={previewRef}
                    className="notes-preview markdown-body"
                    onClick={onPreviewClick}
                    onMouseDown={selectBlock}
                    {...peekEvents}
                    onScroll={(e) => {
                      closePeek();
                      syncScroll(e.currentTarget, editorRef.current);
                    }}
                    dangerouslySetInnerHTML={{ __html: html }}
                  />
                )}
              </div>
              </>
            )}

            <NoteLinksPanel
              index={index}
              scope={selected.scope}
              name={selected.name}
              encrypted={encrypted}
              onFollow={(inner, newTab) => void followRef(inner, newTab)}
              onRelations={setRelations}
              linkEvents={peekEvents}
            />

            <div className="notes-footer">
              <span className={`notes-save-state ${saveState}`}>{locked ? t("Locked") : statusLabel}</span>
              {!locked && (
                <span>
                  {tn(stats.words, "{count} word", "{count} words")} · {tn(stats.lines, "{count} line", "{count} lines")}
                </span>
              )}
            </div>
          </>
        )}
      </section>

      {peek && (
        <NotePeek
          key={`${keyOf(peek.note)}\u0000${peek.inner}`}
          peek={peek}
          root={rootArg(peek.note.scope)}
          scopeLabel={peek.note.scope === "global" ? t("Global") : workspaceName || t("Workspace")}
          encrypted={lists[peek.note.scope].some((n) => n.name === peek.note.name && n.encrypted)}
          render={renderPeek}
          onText={(markdown, note) => loadImages(markdown, note.scope)}
          onOpen={(newTab) => {
            closePeek();
            void followRef(peek.inner, newTab);
          }}
          onEnter={keepPeek}
          onLeave={leavePeek}
        />
      )}

      {exportOpen && (
        <NoteExportModal
          workspaceRoot={workspaceRoot}
          workspaceName={workspaceName}
          note={selected && !locked ? { scope: selected.scope, name: selected.name, content, encrypted } : null}
          renderHtml={(markdown, scope, images) => renderMarkdown(markdown, index, scope, images)}
          initial={exportOpen}
          onClose={() => setExportOpen(null)}
        />
      )}

      {passDialog && (
        <PassphraseDialog
          title={passDialog.kind === "encrypt" ? t("Encrypt note") : t("Change passphrase")}
          submitLabel={passDialog.kind === "encrypt" ? t("Encrypt") : t("Change")}
          onCancel={() => setPassDialog(null)}
          onSubmit={async (pass) => {
            setPassDialog(null);
            await setEncryption(pass);
          }}
        />
      )}
    </div>
  );
}

const DETAIL_WORDS = ["heading", "request", "flow", "global", "encrypted"];

function detailLabel(detail: string): string {
  return detail
    .split(" · ")
    .map((p) => (DETAIL_WORDS.includes(p) ? t(p) : p))
    .join(" · ");
}

function CompletionList({
  completion,
  editor,
  onPick,
}: {
  completion: Completion;
  editor: HTMLTextAreaElement | null;
  onPick: (item: RefSuggestion) => void;
}) {
  const { items, active, at } = completion;
  const width = editor?.clientWidth ?? 0;
  const height = editor?.clientHeight ?? 0;
  const below = at.bottom + COMPLETION_HEIGHT <= height || at.top < COMPLETION_HEIGHT;
  return (
    <div
      className="notes-completion"
      style={{
        left: Math.max(8, Math.min(at.left, width - COMPLETION_WIDTH - 8)),
        width: Math.min(COMPLETION_WIDTH, Math.max(0, width - 16)),
        maxHeight: COMPLETION_HEIGHT,
        ...(below ? { top: at.bottom + 4 } : { bottom: height - at.top + 4 }),
      }}
    >
      {items.map((item, i) => (
        <button
          key={item.insert}
          className={i === active ? "active" : ""}
          ref={i === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
          // Keeps the focus (and the caret) in the editor.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(item)}
        >
          <span className="notes-completion-label">{item.label}</span>
          <span className="notes-completion-detail">{detailLabel(item.detail)}</span>
        </button>
      ))}
    </div>
  );
}

function PassphraseDialog({
  title,
  submitLabel,
  onCancel,
  onSubmit,
}: {
  title: string;
  submitLabel: string;
  onCancel: () => void;
  onSubmit: (pass: string) => void | Promise<void>;
}) {
  const [pass, setPass] = useState("");
  const [again, setAgain] = useState("");
  const tooShort = pass.length > 0 && pass.length < MIN_PASSPHRASE;
  const mismatch = again.length > 0 && pass !== again;
  const valid = pass.length >= MIN_PASSPHRASE && pass === again;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onCancel]);

  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <form
        className="modal notes-pass-modal"
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void onSubmit(pass);
        }}
      >
        <h3>{title}</h3>
        <p className="notes-pass-hint">
          {t("Argon2id + AES-256-GCM. The passphrase is never stored: if you lose it, the note cannot be recovered.")}
        </p>
        <input
          className="kube-input"
          type="password"
          placeholder={t("Passphrase (min {min} characters)", { min: MIN_PASSPHRASE })}
          value={pass}
          autoFocus
          onChange={(e) => setPass(e.target.value)}
        />
        <input
          className="kube-input"
          type="password"
          placeholder={t("Repeat passphrase")}
          value={again}
          onChange={(e) => setAgain(e.target.value)}
        />
        {(tooShort || mismatch) && (
          <div className="notes-unlock-error">
            {tooShort ? t("Use at least {min} characters", { min: MIN_PASSPHRASE }) : t("Passphrases do not match")}
          </div>
        )}
        <div className="notes-pass-actions">
          <button type="button" onClick={onCancel}>
            {t("Cancel")}
          </button>
          <button type="submit" className="primary" disabled={!valid}>
            {submitLabel}
          </button>
        </div>
      </form>
    </div>
  );
}
