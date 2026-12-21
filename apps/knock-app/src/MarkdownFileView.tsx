import { invoke } from "@tauri-apps/api/core";
import DOMPurify from "dompurify";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ConfirmOptions } from "./ConfirmDialog";
import { t, tn, useLanguage } from "./i18n";
import { moveKanbanCard } from "./kanban";
import { markdownToHtml } from "./notesMarkdown";
import { noteNameFor, noteStats, uniqueName } from "./notesModel";
import type { NoteMeta } from "./notesModel";
import { NoteToolbar, actionEdit, applyEdit, type ToolbarAction } from "./NoteToolbar";
import { historyInput, historyKey, isTextField, selectBlock, selectParagraph, showEdit, typedEdit, type HistoryStep } from "./textEditing";
import { newHistory, recordEdit, redoEdit, undoEdit, type StepOptions } from "./textHistory";

/** A markdown file outside the notes store, opened from the file manager. */
export interface MarkdownFile {
  path: string;
  name: string;
  content: string;
  modified: number;
}

type Layout = "edit" | "split" | "preview";

interface Props {
  file: MarkdownFile;
  onClose: () => void;
  /** After importing: the note is in the global store, show it. */
  onImported: (name: string) => void;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
}

export function MarkdownFileView({ file, onClose, onImported, confirm }: Props) {
  useLanguage();
  const [content, setContent] = useState(file.content);
  const [onDisk, setOnDisk] = useState(file.content);
  const [modified, setModified] = useState(file.modified);
  const [layout, setLayout] = useState<Layout>("preview");
  const [busy, setBusy] = useState<"saving" | "importing" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const editorRef = useRef<HTMLTextAreaElement | null>(null);
  const history = useRef(newHistory());
  const contentRef = useRef(content);
  contentRef.current = content;

  const edit = useCallback((next: string, opts?: StepOptions) => {
    recordEdit(history.current, contentRef.current, next, opts);
    contentRef.current = next;
    setContent(next);
  }, []);

  const stepHistory = useCallback((which: HistoryStep) => {
    const change = (which === "undo" ? undoEdit : redoEdit)(history.current, contentRef.current);
    if (!change) return;
    if (editorRef.current) showEdit(editorRef.current, change);
    contentRef.current = change.value;
    setContent(change.value);
  }, []);

  useEffect(() => {
    setContent(file.content);
    setOnDisk(file.content);
    setModified(file.modified);
    setError(null);
    setSavedAt(null);
  }, [file.path, file.content, file.modified]);

  const dirty = content !== onDisk;
  const fileName = file.path.split(/[/\\]/).pop() || file.name;
  const html = useMemo(() => DOMPurify.sanitize(markdownToHtml(content)), [content]);
  const stats = useMemo(() => noteStats(content), [content]);

  const save = useCallback(async () => {
    if (!dirty || busy) return;
    setBusy("saving");
    setError(null);
    try {
      const saved = await invoke<MarkdownFile>("markdown_write", {
        path: file.path,
        content,
        modified,
      });
      setOnDisk(saved.content);
      setModified(saved.modified);
      setSavedAt(Date.now());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(null);
    }
  }, [busy, content, dirty, file.path, modified]);

  /** Kanban boards: ◀ ▶ on a card rewrite the board in the file. */
  function onPreviewClick(e: React.MouseEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement;
    const move = target.closest<HTMLElement>("[data-kanban-move]");
    const board = move?.closest<HTMLElement>("[data-kanban]");
    const card = move?.closest<HTMLElement>("[data-kb-card]");
    if (!move || !board || !card) return;
    e.preventDefault();
    const step = move.dataset.kanbanMove === "1" ? 1 : -1;
    edit(moveKanbanCard(content, board.dataset.kanban ?? "", Number(card.dataset.kbCol), Number(card.dataset.kbCard), step));
  }

  async function reload() {
    try {
      const fresh = await invoke<MarkdownFile>("markdown_read", { path: file.path });
      setContent(fresh.content);
      setOnDisk(fresh.content);
      setModified(fresh.modified);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }

  async function importToNotes() {
    setBusy("importing");
    setError(null);
    try {
      const existing = await invoke<NoteMeta[]>("notes_list", { scope: "global", root: null });
      const name = uniqueName(
        noteNameFor(file.name),
        existing.map((n) => n.name),
      );
      await invoke("notes_create", { scope: "global", root: null, name });
      await invoke("notes_save", { scope: "global", root: null, name, content });
      onImported(name);
    } catch (e) {
      setError(String(e));
      setBusy(null);
    }
  }

  // Escape also reaches the confirmation dialog: without the guard its own
  // Escape would cancel it and ask again.
  const closingRef = useRef(false);
  const close = useCallback(async () => {
    if (closingRef.current) return;
    if (dirty) {
      closingRef.current = true;
      const ok = await confirm({
        title: t("Close without saving?"),
        message: t("The changes to {name} are not saved to the file.", { name: file.name }),
        confirmLabel: t("Close"),
        danger: true,
      });
      closingRef.current = false;
      if (!ok) return;
    }
    onClose();
  }, [confirm, dirty, file.name, onClose]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const step = historyKey(e);
      if (step && (e.target === editorRef.current || !isTextField(e.target))) {
        e.preventDefault();
        stepHistory(step);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      } else if (e.key === "Escape") {
        e.preventDefault();
        void close();
      }
    }
    function onInput(e: InputEvent) {
      const step = historyInput(e);
      if (!step || e.target !== editorRef.current) return;
      e.preventDefault();
      stepHistory(step);
    }
    window.addEventListener("keydown", onKey);
    window.addEventListener("beforeinput", onInput);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("beforeinput", onInput);
    };
  }, [close, save, stepHistory]);

  function runAction(action: ToolbarAction) {
    const ta = editorRef.current;
    if (!ta) return;
    applyEdit(ta, actionEdit(action, ta.value, ta.selectionStart, ta.selectionEnd), edit);
  }

  const state = busy === "saving"
    ? t("Saving…")
    : dirty
      ? t("Unsaved changes")
      : savedAt
        ? t("Saved")
        : t("No changes");

  return (
    <div className="mdfile">
      <div className="mdfile-header">
        <div className="mdfile-title">
          <span className="mdfile-name" title={file.path}>
            {fileName}
          </span>
          <span className="mdfile-path" title={file.path}>
            {file.path}
          </span>
        </div>
        <div className="mdfile-actions">
          <div className="sidebar-view-toggle" role="group" aria-label={t("Layout")}>
            {(["preview", "split", "edit"] as Layout[]).map((l) => (
              <button
                key={l}
                className={layout === l ? "active" : ""}
                onClick={() => setLayout(l)}
                title={l === "preview" ? t("Preview") : l === "split" ? t("Split") : t("Edit")}
              >
                {l === "preview" ? t("Preview") : l === "split" ? t("Split") : t("Edit")}
              </button>
            ))}
          </div>
          <button onClick={() => void reload()} disabled={!!busy} title={t("Read the file again from disk")}>
            {t("Reload")}
          </button>
          <button onClick={() => void importToNotes()} disabled={!!busy}>
            {busy === "importing" ? t("Saving…") : t("Save as note")}
          </button>
          <button className="primary" onClick={() => void save()} disabled={!dirty || !!busy}>
            {t("Save to file")}
          </button>
          <button className="mdfile-close" onClick={() => void close()} title={t("Close")}>
            ✕
          </button>
        </div>
      </div>

      {error && (
        <div className="notes-error" onClick={() => setError(null)}>
          {error}
        </div>
      )}

      {layout !== "preview" && <NoteToolbar onAction={runAction} onImage={() => {}} imageDisabled={t("Images can only be added to notes.")} />}

      <div className={`notes-body layout-${layout}`}>
        {layout !== "preview" && (
          <div className="notes-editor-wrap">
            <textarea
              ref={editorRef}
              className="notes-editor"
              value={content}
              spellCheck={false}
              onChange={(e) => edit(e.target.value, typedEdit(e))}
              onMouseDown={selectParagraph}
            />
          </div>
        )}
        {layout !== "edit" && (
          <div
            className="notes-preview markdown-body"
            onMouseDown={selectBlock}
            onClick={onPreviewClick}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        )}
      </div>

      <div className="notes-footer">
        <span className={`notes-save-state ${dirty ? "dirty" : "saved"}`}>{state}</span>
        <span>
          {tn(stats.words, "{count} word", "{count} words")} · {tn(stats.lines, "{count} line", "{count} lines")}
        </span>
      </div>
    </div>
  );
}
