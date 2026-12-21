// Markdown → HTML for the notes preview: GFM, highlighted code blocks and
// masked secrets. The output still has to go through DOMPurify (the view does
// it; this module stays DOM-free so it can be unit-tested in node).
//
// Secrets: `||value||` inline, or a ```secret fenced block. They render masked
// with Show / Copy buttons, so the value can be copied without ever being on
// screen (screen sharing).

import hljs from "highlight.js/lib/common";
import { Marked, type Tokens } from "marked";
import { refLabel } from "./noteRefs.js";
import { isAttachment } from "./notesFormat.js";
import { DiagramError, renderDiagram } from "./diagrams.js";
import { kanbanSignature, parseKanban } from "./kanban.js";

const MASK = "••••••••";

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function secretButtons(): string {
  return (
    '<button type="button" class="note-secret-btn" data-secret-action="reveal">Show</button>' +
    '<button type="button" class="note-secret-btn" data-secret-action="copy">Copy</button>'
  );
}

function inlineSecret(value: string): string {
  return (
    '<span class="note-secret">' +
    `<span class="note-secret-mask">${MASK}</span>` +
    `<span class="note-secret-value">${escapeHtml(value)}</span>` +
    secretButtons() +
    "</span>"
  );
}

function blockSecret(value: string): string {
  const lines = value.split("\n").length;
  return (
    '<div class="note-secret note-secret-block">' +
    `<span class="note-secret-mask">${MASK}${lines > 1 ? ` <em>${lines} lines</em>` : ""}</span>` +
    secretButtons() +
    `<pre class="note-secret-value"><code>${escapeHtml(value)}</code></pre>` +
    "</div>"
  );
}

/** Highlighted HTML for `code`, escaped plain text when the language is unknown. */
export function highlightCode(code: string, lang: string): string {
  if (lang && hljs.getLanguage(lang)) {
    try {
      return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
    } catch {
      // fall through to plain text
    }
  }
  return escapeHtml(code);
}

const DIAGRAM_LANGS: Record<string, "mermaid" | "uml"> = { mermaid: "mermaid", uml: "uml", plantuml: "uml", puml: "uml" };

/** Header with the language and the copy button, shared by the block kinds. */
function blockHead(label: string): string {
  return (
    `<div class="note-code-head"><span class="note-code-lang">${escapeHtml(label)}</span>` +
    '<button type="button" class="note-code-copy" data-code-action="copy">Copy</button></div>'
  );
}

/** The source stays in the page (hidden) so Copy works the same as in code blocks. */
function hiddenSource(text: string): string {
  return `<pre hidden><code>${escapeHtml(text)}</code></pre>`;
}

function diagramBlock(text: string, lang: string, kind: "mermaid" | "uml"): string {
  try {
    const svg = renderDiagram(text, kind);
    return (
      `<div class="note-code note-diagram" data-diagram="${kind}">${blockHead(lang)}` +
      `<div class="note-diagram-body">${svg}</div>${hiddenSource(text)}</div>\n`
    );
  } catch (e) {
    const msg = e instanceof DiagramError ? e.message : "could not draw this diagram";
    return (
      `<div class="note-code note-diagram note-diagram-error">${blockHead(lang)}` +
      `<div class="note-diagram-msg">${escapeHtml(msg)}</div>` +
      `<pre><code class="hljs">${escapeHtml(text)}</code></pre></div>\n`
    );
  }
}

function kanbanBlock(text: string): string {
  const columns = parseKanban(text);
  const sig = kanbanSignature(text);
  const board = columns
    .map((col, ci) => {
      const cards = col.cards
        .map((card, ki) => {
          const move = (step: -1 | 1, glyph: string, label: string) =>
            ci + step < 0 || ci + step >= columns.length
              ? ""
              : `<button type="button" class="kb-move" data-kanban-move="${step}" title="${label}" aria-label="${label}">${glyph}</button>`;
          const detail = card.detail.length
            ? `<div class="kb-detail">${card.detail.map((d) => notesMarked.parseInline(d, { async: false }) as string).join("<br>")}</div>`
            : "";
          return (
            `<div class="kb-card${card.done ? " done" : ""}" data-kb-col="${ci}" data-kb-card="${ki}">` +
            `<div class="kb-text">${notesMarked.parseInline(card.text, { async: false }) as string}${detail}</div>` +
            `<div class="kb-actions">${move(-1, "◀", "Move left")}${move(1, "▶", "Move right")}</div></div>`
          );
        })
        .join("");
      return (
        `<div class="kb-col"><div class="kb-title"><span>${escapeHtml(col.title)}</span>` +
        `<span class="kb-count">${col.cards.length}</span></div>${cards}</div>`
      );
    })
    .join("");
  return (
    `<div class="note-code note-kanban" data-kanban="${sig}">${blockHead("kanban")}` +
    `<div class="kb-board">${board || '<div class="note-diagram-msg">Empty board: add “## Column” and “- card” lines.</div>'}</div>` +
    `${hiddenSource(text)}</div>\n`
  );
}

function codeBlock({ text, lang }: Tokens.Code): string {
  const language = (lang ?? "").trim().split(/\s+/)[0].toLowerCase();
  if (language === "secret") return blockSecret(text);
  if (language === "kanban") return kanbanBlock(text);
  const diagram = DIAGRAM_LANGS[language];
  if (diagram) return diagramBlock(text, language, diagram);
  const safeLang = language.replace(/[^\w+#-]/g, "");
  const label = safeLang ? `<span class="note-code-lang">${escapeHtml(safeLang)}</span>` : "<span></span>";
  return (
    '<div class="note-code">' +
    `<div class="note-code-head">${label}` +
    '<button type="button" class="note-code-copy" data-code-action="copy">Copy</button></div>' +
    `<pre><code class="hljs${safeLang ? ` language-${safeLang}` : ""}">${highlightCode(text, safeLang)}</code></pre>` +
    "</div>\n"
  );
}

/** The `src` for an image stored next to the notes (`attachments/…`):
 *  null while it loads, "" when it is missing. */
export type ImageResolver = (path: string) => string | null;

let resolveImage: ImageResolver = () => null;

/** `![alt|300](…)` (as in Obsidian) sets the width. */
function sized(text: string): { alt: string; width: string } {
  const m = /^(.*?)\s*\|\s*(\d{1,4})(?:x\d{1,4})?$/.exec(text);
  return m ? { alt: m[1], width: ` width="${m[2]}"` } : { alt: text, width: "" };
}

/** Remote images are not loaded (see the CSP): just opening a note would tell
 *  that server about it, with whatever was put in the URL. Shown as a link. */
function image({ href, text }: Tokens.Image): string {
  const { alt, width } = sized(text);
  if (/^data:image\//i.test(href)) return `<img src="${escapeHtml(href)}" alt="${escapeHtml(alt)}"${width}>`;
  let path = href;
  try {
    path = decodeURI(href);
  } catch {
    // keep as written
  }
  if (isAttachment(path)) {
    path = path.replace(/^\.\//, "");
    const src = resolveImage(path);
    if (src) return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" title="${escapeHtml(path)}"${width}>`;
    const state = src === null ? "loading" : "missing";
    return `<span class="note-image-placeholder ${state}" title="${escapeHtml(path)}">${escapeHtml(alt || path)}</span>`;
  }
  return `<a href="${escapeHtml(href)}" class="note-remote-image">${escapeHtml(alt || href)}</a>`;
}

// Mirrors `knock_core::note_refs::tags`: `#` after the start, a space, `(` or
// `,`; letters, digits, `_`, `-` and `/`; at least one letter.
const TAG_START = /(^|[\s(,])#[\p{L}\p{N}_\-/]*\p{L}/u;
const TAG = /^#([\p{L}\p{N}_\-/]+)/u;

/** Kind of target of a reference; shown as a CSS class. */
export type RefKindResolver = (inner: string) => string;

// Rendering is synchronous, so the resolver of the call in progress is enough.
let resolveKind: RefKindResolver = () => "note";

const notesMarked = new Marked(
  { gfm: true },
  {
    renderer: { code: codeBlock, image },
    extensions: [
      {
        name: "secret",
        level: "inline",
        start(src: string) {
          const i = src.indexOf("||");
          return i < 0 ? undefined : i;
        },
        tokenizer(src: string) {
          const m = /^\|\|([^|\n]+?)\|\|/.exec(src);
          if (m) return { type: "secret", raw: m[0], text: m[1] };
          return undefined;
        },
        renderer(token) {
          return inlineSecret(String(token.text ?? ""));
        },
      },
      {
        name: "noteTag",
        level: "inline",
        start(src: string) {
          const m = TAG_START.exec(src);
          return m ? m.index + m[1].length : undefined;
        },
        tokenizer(src: string) {
          const m = TAG.exec(src);
          const tag = m?.[1].replace(/\/+$/, "");
          if (m && tag && /\p{L}/u.test(tag)) return { type: "noteTag", raw: "#" + tag, text: tag };
          return undefined;
        },
        renderer(token) {
          const tag = escapeHtml(String(token.text ?? ""));
          return `<a href="#" class="note-tag" data-note-tag="${tag}">#${tag}</a>`;
        },
      },
      {
        name: "noteRef",
        level: "inline",
        start(src: string) {
          const i = src.search(/!?\[\[/);
          return i < 0 ? undefined : i;
        },
        tokenizer(src: string) {
          const m = /^!?\[\[([^[\]\n](?:[^[\n]*?))\]\]/.exec(src);
          if (m && m[1].trim()) return { type: "noteRef", raw: m[0], text: m[1] };
          return undefined;
        },
        renderer(token) {
          const inner = String(token.text ?? "");
          const kind = resolveKind(inner).replace(/[^\w-]/g, "");
          return (
            `<a href="#" class="note-ref ${kind}" data-note-ref="${escapeHtml(inner)}">` +
            `${escapeHtml(refLabel(inner))}</a>`
          );
        },
      },
    ],
  },
);

export function markdownToHtml(
  src: string,
  resolve: RefKindResolver = () => "note",
  images: ImageResolver = () => null,
): string {
  resolveKind = resolve;
  resolveImage = images;
  return notesMarked.parse(src, { async: false }) as string;
}
