import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open, save } from "@tauri-apps/plugin-dialog";
import { t, tn } from "./i18n";
import { escapeHtml, type ImageResolver } from "./notesMarkdown";
import { attachmentsIn, imageType } from "./notesFormat";
import type { NoteScope } from "./notesModel";
import { maskSecrets } from "./noteRefs";
import blockCss from "./noteBlocks.css?inline";

interface OpenNote {
  scope: NoteScope;
  name: string;
  content: string;
  encrypted: boolean;
}

interface Props {
  workspaceRoot: string | null;
  workspaceName?: string;
  /** The note on screen, unlocked; null when none is open (or it is locked). */
  note: OpenNote | null;
  /** Markdown → sanitized HTML, as the preview renders it. */
  renderHtml: (markdown: string, scope: NoteScope, images?: ImageResolver) => string;
  initial: "note" | "all";
  onClose: () => void;
}

interface ExportResult {
  dir: string | null;
  notes: number;
  encryptedCopied: number;
  encryptedSkipped: number;
  images: number;
}

type Done = { kind: "file"; path: string } | { kind: "folder"; result: ExportResult };

function toBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

const today = () => new Date().toISOString().slice(0, 10);

function htmlDocument(title: string, body: string, lang: string): string {
  // Buttons only work inside the app.
  const clean = body.replace(/<button\b[^>]*class="(?:note-secret-btn|note-code-copy|kb-move)"[^>]*>[\s\S]*?<\/button>/g, "");
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
  :root { color-scheme: light dark; --fg: #1e2129; --dim: #5c6370; --bg: #ffffff; --soft: #f2f3f6; --border: #e1e4e9; --accent: #6a4ff0; }
  @media (prefers-color-scheme: dark) { :root { --fg: #d6d8e0; --dim: #8a8c98; --bg: #1a1b22; --soft: #23242d; --border: #2e2f3a; --accent: #9e85ff; } }
  body { margin: 0 auto; max-width: 760px; padding: 40px 24px 80px; background: var(--bg); color: var(--fg);
    font: 15px/1.65 ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
  h1, h2, h3, h4 { line-height: 1.3; margin: 1.6em 0 0.6em; }
  .note-title { margin-top: 0; font-size: 1.9em; }
  a { color: var(--accent); }
  code, pre { font-family: ui-monospace, "JetBrains Mono", Menlo, monospace; font-size: 0.9em; }
  :not(pre) > code { background: var(--soft); padding: 0.1em 0.35em; border-radius: 4px; }
  pre { background: var(--soft); padding: 12px 14px; border-radius: 6px; overflow-x: auto; }
  blockquote { margin: 0; padding-left: 14px; border-left: 3px solid var(--border); color: var(--dim); }
  table { border-collapse: collapse; } th, td { border: 1px solid var(--border); padding: 4px 10px; }
  img { max-width: 100%; }
  .note-secret-mask { display: none; }
  .note-secret-value { background: var(--soft); border-radius: 4px; padding: 0 0.3em; }
  .note-diagram, .note-kanban { --dg-bg: var(--bg); --dg-node: var(--soft); --dg-stroke: var(--accent); --dg-text: var(--fg); --dg-dim: var(--dim); --dg-line: var(--dim); --dg-group: var(--soft); --dg-note: var(--soft); --dg-card: var(--bg); --dg-border: var(--border); --dg-hover: var(--border); --dg-ok: #2e9d4f; }
  .note-code { border: 1px solid var(--border); border-radius: 6px; margin: 0 0 1em; overflow: hidden; }
  .note-code-head { padding: 3px 10px; font-size: 11px; color: var(--dim); border-bottom: 1px solid var(--border); }
  .note-diagram-body { text-align: center; overflow-x: auto; padding: 12px; }
  .note-ref { color: var(--accent); text-decoration: none; border-bottom: 1px dotted var(--accent); }
  @media print { body { padding: 0; } }
${blockCss}
</style>
</head>
<body>
<h1 class="note-title">${escapeHtml(title)}</h1>
${clean}
</body>
</html>
`;
}

export function NoteExportModal({ workspaceRoot, workspaceName, note, renderHtml, initial, onClose }: Props) {
  const [what, setWhat] = useState<"note" | "all">(note ? initial : "all");
  const [format, setFormat] = useState<"md" | "html">("md");
  const [scopes, setScopes] = useState<NoteScope[]>(workspaceRoot ? ["global", "workspace"] : ["global"]);
  const [includeSecrets, setIncludeSecrets] = useState(false);
  const [includeEncrypted, setIncludeEncrypted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Done | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [busy, onClose]);

  function toggleScope(scope: NoteScope, on: boolean) {
    setScopes((s) => (on ? [...new Set([...s, scope])] : s.filter((x) => x !== scope)));
  }

  async function exportNote(n: OpenNote) {
    const path = await save({
      defaultPath: `${n.name}.${format}`,
      filters: [format === "md" ? { name: "Markdown", extensions: ["md"] } : { name: "HTML", extensions: ["html"] }],
    });
    if (!path) return;
    const markdown = includeSecrets ? n.content : maskSecrets(n.content);
    const images = attachmentsIn(markdown);
    const root = n.scope === "workspace" ? workspaceRoot : null;
    let content = markdown;
    if (format === "html") {
      // A web page travels alone: its images go inside it.
      const inline = new Map<string, string>();
      for (const image of images) {
        const buf = await invoke<ArrayBuffer>("notes_attachment_read", { scope: n.scope, root, path: image }).catch(() => null);
        if (buf) inline.set(image, `data:${imageType(image) ?? "application/octet-stream"};base64,${toBase64(buf)}`);
      }
      const html = renderHtml(markdown, n.scope, (p) => inline.get(p) ?? "");
      content = htmlDocument(n.name, html, document.documentElement.lang || "en");
    }
    await invoke("notes_export_file", {
      path,
      content,
      scope: n.scope,
      root,
      images: format === "md" ? images : [],
    });
    setDone({ kind: "file", path });
  }

  async function exportAll() {
    const dest = await open({ directory: true, title: t("Choose where to create the export folder") });
    if (typeof dest !== "string") return;
    const result = await invoke<ExportResult>("notes_export", {
      root: workspaceRoot,
      workspaceName: workspaceName ?? null,
      dest,
      folder: `knock-notes-${today()}`,
      scopes,
      includeSecrets,
      includeEncrypted,
    });
    setDone({ kind: "folder", result });
  }

  async function run() {
    setBusy(true);
    setError(null);
    try {
      if (what === "note" && note) await exportNote(note);
      else await exportAll();
    } catch (e) {
      setError(typeof e === "string" ? e : e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    const r = done.kind === "folder" ? done.result : null;
    return (
      <div className="modal-backdrop" onClick={onClose}>
        <div className="modal note-export-modal" onClick={(e) => e.stopPropagation()}>
          <h2>{t("Export finished")}</h2>
          {done.kind === "file" ? (
            <div className="modal-location">
              <span>
                <code>{done.path}</code>
              </span>
            </div>
          ) : r && r.dir ? (
            <>
              <div>
                {tn(r.notes, "{count} note exported", "{count} notes exported")}
                {r.encryptedCopied > 0 &&
                  ` · ${tn(r.encryptedCopied, "{count} encrypted note copied still encrypted", "{count} encrypted notes copied still encrypted")}`}
                {r.images > 0 && ` · ${tn(r.images, "{count} image", "{count} images")}`}
                {r.encryptedSkipped > 0 &&
                  ` · ${tn(r.encryptedSkipped, "{count} encrypted note left out", "{count} encrypted notes left out")}`}
              </div>
              <div className="modal-location">
                <span>
                  <code>{r.dir}</code>
                </span>
                <button onClick={() => void invoke("notes_open_folder", { path: r.dir }).catch((e) => setError(String(e)))}>
                  {t("Show folder")}
                </button>
              </div>
            </>
          ) : (
            <div>
              {r && r.encryptedSkipped > 0
                ? t("Nothing exported: every note is encrypted. Turn on “Include encrypted notes” to copy them.")
                : t("Nothing to export: there are no notes yet.")}
            </div>
          )}
          {error && <div className="error">{error}</div>}
          <div className="row right">
            <button className="primary" onClick={onClose}>
              {t("Done")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const nothingSelected = what === "all" && scopes.length === 0;
  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="modal note-export-modal" onClick={(e) => e.stopPropagation()}>
        <h2>{t("Export notes")}</h2>

        <div className="settings-section">
          <div className="settings-label">{t("What")}</div>
          <div className="notes-segmented">
            <button
              className={what === "note" ? "active" : ""}
              disabled={!note}
              title={note ? note.name : t("Open (and unlock) a note to export it alone")}
              onClick={() => setWhat("note")}
            >
              {t("This note")}
            </button>
            <button className={what === "all" ? "active" : ""} onClick={() => setWhat("all")}>
              {t("All notes")}
            </button>
          </div>
        </div>

        {what === "note" && note ? (
          <>
            <div className="settings-section">
              <div className="settings-label">{t("Format")}</div>
              <div className="notes-segmented">
                <button className={format === "md" ? "active" : ""} onClick={() => setFormat("md")}>
                  Markdown (.md)
                </button>
                <button className={format === "html" ? "active" : ""} onClick={() => setFormat("html")}>
                  {t("Web page")} (.html)
                </button>
              </div>
              <div className="modal-hint">
                {format === "md"
                  ? t("As written, [[links]] and #tags included: opens in any Markdown editor.")
                  : t("Formatted like the preview, ready to share, print or save as PDF.")}
              </div>
            </div>
            {note.encrypted && (
              <div className="modal-hint warn">{t("This note is encrypted: the exported file will not be.")}</div>
            )}
          </>
        ) : (
          <div className="settings-section">
            <div className="settings-label">{t("From")}</div>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={scopes.includes("global")}
                onChange={(e) => toggleScope("global", e.target.checked)}
              />
              {t("Global notes")}
            </label>
            {workspaceRoot && (
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={scopes.includes("workspace")}
                  onChange={(e) => toggleScope("workspace", e.target.checked)}
                />
                {t("Notes of {workspace}", { workspace: workspaceName || t("this workspace") })}
              </label>
            )}
            <label className="checkbox">
              <input type="checkbox" checked={includeEncrypted} onChange={(e) => setIncludeEncrypted(e.target.checked)} />
              {t("Include encrypted notes (copied still encrypted, as .knote)")}
            </label>
            <div className="modal-hint">
              {t("Creates a folder with one .md file per note, ready for any Markdown editor or as a backup.")}
            </div>
          </div>
        )}

        <div className="settings-section">
          <label className="checkbox">
            <input type="checkbox" checked={includeSecrets} onChange={(e) => setIncludeSecrets(e.target.checked)} />
            {t("Include secrets (||…|| and secret blocks)")}
          </label>
          <div className={`modal-hint${includeSecrets ? " warn" : ""}`}>
            {includeSecrets
              ? t("Their values will be readable by anyone who opens the files.")
              : t("Their values are replaced with ••••••••.")}
          </div>
        </div>

        {error && <div className="error">{error}</div>}

        <div className="row right">
          <button onClick={onClose} disabled={busy}>
            {t("Cancel")}
          </button>
          <button className="primary" onClick={() => void run()} disabled={busy || nothingSelected}>
            {busy ? t("Exporting…") : t("Export…")}
          </button>
        </div>
      </div>
    </div>
  );
}
