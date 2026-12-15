import { useEffect, useMemo, useState } from "react";
import { t, tn } from "./i18n";
import type { NoteScope } from "./notesModel";
import { backlinksOf, innerOf, refLabel, refTo, type NoteLink, type NotesIndex } from "./noteRefs";

interface Props {
  index: NotesIndex;
  scope: NoteScope;
  name: string;
  encrypted: boolean;
  onFollow: (inner: string, newTab: boolean) => void;
  onRelations: (relations: string[]) => Promise<void>;
  /** For the elements with `data-note-ref`. */
  linkEvents: React.HTMLAttributes<HTMLElement>;
}

const OPEN_KEY = "knock.notes.linksOpen";

function readOpen(): boolean {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function uniqueLinks(links: readonly NoteLink[]): NoteLink[] {
  const seen = new Set<string>();
  return links.filter((l) => {
    const key = `${l.kind}\u0000${l.scope ?? ""}\u0000${l.target}\u0000${l.heading ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Notes have their own card; what else there is to say of a link. */
function linkTitle(l: NoteLink): string | undefined {
  if (l.kind === "broken") return t("Nothing with this name: click to create the note");
  if (l.heading_found === false) return t("{target} has no heading \"{heading}\"", { target: l.target, heading: l.heading ?? "" });
  return l.kind === "note" ? undefined : l.target;
}

/** Backlinks and links of the open note; relations when it is encrypted. */
export function NoteLinksPanel({ index, scope, name, encrypted, onFollow, onRelations, linkEvents }: Props) {
  const [open, setOpen] = useState(readOpen);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => setDraft(""), [scope, name]);

  const note = index.notes.find((n) => n.scope === scope && n.name === name);
  const backlinks = useMemo(() => backlinksOf(index, scope, name), [index, scope, name]);
  const links = useMemo(() => uniqueLinks(note?.links ?? []), [note]);
  const broken = links.filter((l) => l.kind === "broken").length;
  const relations = note?.relations ?? [];

  const options = useMemo(() => {
    if (!encrypted || !open) return [];
    const notes = index.notes
      .filter((n) => n.scope !== scope || n.name !== name)
      .map((n) => refTo(index, scope, n))
      .filter((r): r is string => r !== null);
    const files = (paths: string[], dir: string, prefix: string) =>
      paths.map((p) => `${prefix}:${p.replace(new RegExp(`^${dir}/`), "").replace(/\.toml$/, "")}`);
    return [...notes, ...files(index.requests, "requests", "request"), ...files(index.flows, "flows", "flow")];
  }, [index, scope, name, encrypted, open]);

  function toggle() {
    setOpen((o) => {
      try {
        localStorage.setItem(OPEN_KEY, o ? "0" : "1");
      } catch {
        // not remembered
      }
      return !o;
    });
  }

  async function saveRelations(next: string[]) {
    setBusy(true);
    try {
      await onRelations(next);
      setDraft("");
    } catch {
      // the view shows the error; keep the draft to fix it
    } finally {
      setBusy(false);
    }
  }

  /** What a chip needs to behave as a link of the text. */
  const link = (inner: string) => ({
    "data-note-ref": inner,
    onClick: (e: React.MouseEvent) => onFollow(inner, e.metaKey || e.ctrlKey),
  });

  const summary = [
    tn(backlinks.length, "{count} backlink", "{count} backlinks"),
    encrypted
      ? tn(relations.length, "{count} relation", "{count} relations")
      : tn(links.length, "{count} link", "{count} links"),
    ...(broken ? [t("{count} broken", { count: broken })] : []),
  ].join(" · ");

  return (
    <div className="notes-links">
      <button className="notes-links-toggle" onClick={toggle} aria-expanded={open}>
        <span aria-hidden>{open ? "▾" : "▸"}</span> {summary}
      </button>
      {open && (
        <div className="notes-links-body" {...linkEvents}>
          <div className="notes-links-col">
            <div className="notes-section-title">{t("Linked from")}</div>
            {backlinks.length === 0 && <div className="notes-links-empty">{t("No note links here")}</div>}
            <div className="notes-chips">
              {backlinks.map((b) => (
                <button
                  key={`${b.scope}:${b.name}`}
                  className="notes-chip"
                  {...link(`${b.scope}:${b.name}`)}
                >
                  {b.name}
                  {b.count > 1 && <em>×{b.count}</em>}
                </button>
              ))}
            </div>
          </div>
          <div className="notes-links-col">
            <div className="notes-section-title">{encrypted ? t("Relations") : t("Links to")}</div>
            {encrypted ? (
              <>
                <div className="notes-links-empty">
                  {t("Stored unencrypted, visible while the note is locked. Links in its text are never indexed.")}
                </div>
                <div className="notes-chips">
                  {relations.map((r, i) => (
                    <span key={r} className={`notes-chip ${note?.links[i]?.kind ?? ""}`}>
                      <button {...link(r)}>{refLabel(r)}</button>
                      <button
                        className="notes-chip-remove"
                        aria-label={t("Remove relation {name}", { name: r })}
                        disabled={busy}
                        onClick={() => void saveRelations(relations.filter((x) => x !== r))}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
                <form
                  className="notes-relation-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const r = innerOf(draft.trim()).trim();
                    if (r && !relations.includes(r)) void saveRelations([...relations, r]);
                  }}
                >
                  <input
                    className="kube-input"
                    list="notes-relation-options"
                    placeholder={t("Note, request:… or flow:…")}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                  />
                  <datalist id="notes-relation-options">
                    {options.map((o) => (
                      <option key={o} value={o} />
                    ))}
                  </datalist>
                  <button type="submit" disabled={busy || !draft.trim()}>
                    {t("Add")}
                  </button>
                </form>
              </>
            ) : (
              <>
                {links.length === 0 && <div className="notes-links-empty">{t("Type [[ to link a note")}</div>}
                <div className="notes-chips">
                  {links.map((l) => (
                    <button
                      key={l.raw}
                      className={`notes-chip ${l.kind}${l.heading_found === false ? " broken" : ""}`}
                      title={linkTitle(l)}
                      {...link(innerOf(l.raw))}
                    >
                      {refLabel(innerOf(l.raw).replace(/\\?\|.*$/, ""))}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
