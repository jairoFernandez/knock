import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { t } from "./i18n";
import { IS_MAC } from "./NoteToolbar";
import { sameHeading } from "./noteRefs";
import type { NoteId } from "./notesTabs";

/** The note a link goes to, shown next to the link. */
export interface Peek {
  note: NoteId;
  heading: string | null;
  /** The reference as written, to follow it. */
  inner: string;
  at: DOMRect;
}

const OPEN_MS = 350;
const CLOSE_MS = 250;
const WIDTH = 420;
const MAX_HEIGHT = 380;
const COMFORTABLE_HEIGHT = 260;
const GAP = 6;
const MARGIN = 8;

/** Hovering a `[data-note-ref]` opens its card after a moment, and the right
 *  button at once. `events` go in whatever element holds the links. */
export function useNotePeek(resolve: (inner: string) => Pick<Peek, "note" | "heading"> | null, openInNewTab: (inner: string) => void) {
  const [peek, setPeek] = useState<Peek | null>(null);
  const timer = useRef(0);
  const mouse = useRef({ x: -1, y: -1 });

  const keep = useCallback(() => window.clearTimeout(timer.current), []);
  const close = useCallback(() => {
    keep();
    setPeek(null);
  }, [keep]);
  const leave = useCallback(() => {
    keep();
    timer.current = window.setTimeout(() => setPeek(null), CLOSE_MS);
  }, [keep]);
  useEffect(() => keep, [keep]);

  const isOpen = peek !== null;
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
    };
  }, [isOpen, close]);

  const linkOf = (e: React.MouseEvent) => (e.target as Element).closest<HTMLElement>("[data-note-ref]");

  function peekOf(link: HTMLElement, y: number): Peek | null {
    const inner = link.dataset.noteRef ?? "";
    const found = resolve(inner);
    if (!found) return null;
    // A link split in two lines has a box in each.
    const boxes = Array.from(link.getClientRects());
    return { ...found, inner, at: boxes.find((r) => y >= r.top && y <= r.bottom) ?? link.getBoundingClientRect() };
  }

  const events = {
    onMouseOver(e: React.MouseEvent) {
      const link = linkOf(e);
      if (!link || e.buttons || link.contains(e.relatedTarget as Node | null)) return;
      // It was the page that moved: the note changed under a still mouse.
      if (e.clientX === mouse.current.x && e.clientY === mouse.current.y) return;
      const { clientY } = e;
      keep();
      timer.current = window.setTimeout(() => setPeek(link.isConnected ? peekOf(link, clientY) : null), peek ? CLOSE_MS : OPEN_MS);
    },
    onMouseMove(e: React.MouseEvent) {
      mouse.current = { x: e.clientX, y: e.clientY };
    },
    onMouseOut(e: React.MouseEvent) {
      const link = linkOf(e);
      if (link && !link.contains(e.relatedTarget as Node | null)) leave();
    },
    onContextMenu(e: React.MouseEvent) {
      const link = linkOf(e);
      const next = link && peekOf(link, e.clientY);
      if (!next) return;
      e.preventDefault();
      keep();
      setPeek(next);
    },
    onMouseUp(e: React.MouseEvent) {
      const inner = e.button === 1 ? linkOf(e)?.dataset.noteRef : undefined;
      if (inner && resolve(inner)) openInNewTab(inner);
    },
    onAuxClick(e: React.MouseEvent) {
      if (e.button === 1 && linkOf(e)) e.preventDefault();
    },
  };

  return { peek, events, keep, leave, close };
}

interface Props {
  peek: Peek;
  root: string | null;
  scopeLabel: string;
  encrypted: boolean;
  render: (markdown: string, note: NoteId) => string;
  /** Its text arrived: time to load the images it shows. */
  onText: (markdown: string, note: NoteId) => void;
  onOpen: (newTab: boolean) => void;
  onEnter: () => void;
  onLeave: () => void;
}

export function NotePeek({ peek, root, scopeLabel, encrypted, render, onText, onOpen, onEnter, onLeave }: Props) {
  const { note, heading, at } = peek;
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (encrypted) return;
    let current = true;
    invoke<string>("notes_read", { scope: note.scope, root, name: note.name, passphrase: null })
      .then((markdown) => {
        if (!current) return;
        setText(markdown);
        onText(markdown, note);
      })
      .catch(() => current && setFailed(true));
    return () => {
      current = false;
    };
    // One card per link: see its `key`.
  }, []);

  const html = useMemo(() => (text === null ? "" : render(text, note)), [text, render, note]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body || !heading || text === null) return;
    const found = Array.from(body.querySelectorAll("h1,h2,h3,h4,h5,h6")).find((h) => sameHeading(heading, h.textContent ?? ""));
    if (found) body.scrollTop = found.getBoundingClientRect().top - body.getBoundingClientRect().top - MARGIN;
  }, [text, heading]);

  const below = window.innerHeight - at.bottom - GAP - MARGIN;
  const above = at.top - GAP - MARGIN;
  const up = below < COMFORTABLE_HEIGHT && above > below;
  const style: React.CSSProperties = {
    width: WIDTH,
    left: Math.max(MARGIN, Math.min(at.left, window.innerWidth - WIDTH - MARGIN)),
    maxHeight: Math.min(MAX_HEIGHT, up ? above : below),
    ...(up ? { bottom: window.innerHeight - at.top + GAP } : { top: at.bottom + GAP }),
  };

  const message = encrypted
    ? t("Encrypted note: open it to unlock it")
    : failed
      ? t("The note could not be read")
      : text === null
        ? t("Loading…")
        : text.trim()
          ? null
          : t("This note is empty");

  return (
    <div className="note-peek" role="dialog" aria-label={note.name} style={style} onMouseEnter={onEnter} onMouseLeave={onLeave}>
      <div className="note-peek-head">
        <span className="note-peek-title">
          {note.name}
          {heading && <span className="note-peek-heading"> › {heading}</span>}
        </span>
        <span className="notes-scope">{scopeLabel}</span>
      </div>
      <div className="note-peek-body" ref={bodyRef}>
        {message ? (
          <div className="note-peek-message">{message}</div>
        ) : (
          <div className="note-peek-text markdown-body" dangerouslySetInnerHTML={{ __html: html }} />
        )}
      </div>
      <div className="note-peek-actions">
        <button onClick={() => onOpen(false)}>{t("Open here")}</button>
        <button onClick={() => onOpen(true)} title={t("{key}-click on the link", { key: IS_MAC ? "⌘" : "Ctrl" })}>
          {t("Open in a new tab")}
        </button>
      </div>
    </div>
  );
}
