import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { t } from "./i18n";
import { relativeTime, type NoteScope } from "./notesModel";
import { authorsLabel, maskSecrets, type PendingReview } from "./noteRefs";
import { diffLines } from "./tools/DiffTool";

export interface NoteReviewData {
  base: string | null;
  current: string;
  upto: number;
  editedSince: boolean;
}

interface Props {
  scope: NoteScope;
  root: string | null;
  name: string;
  pending: PendingReview;
  /** Changes with the note on disk, so the diff follows it. */
  revision: number;
  now: number;
  onApprove: (upto: number) => Promise<void>;
  onDiscard: () => Promise<void>;
}

/** What agents changed in the open note, to approve or undo it. */
export function NoteReview({ scope, root, name, pending, revision, now, onApprove, onDiscard }: Props) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<NoteReviewData | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setOpen(false);
    setData(null);
  }, [scope, name]);

  useEffect(() => {
    if (!open) return;
    let stale = false;
    invoke<NoteReviewData>("notes_review", { scope, root, name }).then(
      (d) => {
        if (!stale) setData(d);
      },
      () => {
        if (!stale) setData(null);
      },
    );
    return () => {
      stale = true;
    };
  }, [open, scope, root, name, pending.upto, revision]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    try {
      await action();
    } finally {
      setBusy(false);
    }
  }

  const lines =
    open && data
      ? diffLines(maskSecrets(data.base ?? "").split("\n"), maskSecrets(data.current).split("\n")).filter(
          (l) => data.base !== null || l.kind === "add",
        )
      : [];

  const authors = authorsLabel(pending) === "an agent" ? t("an agent") : authorsLabel(pending);
  const rel = relativeTime(pending.last_at, now);

  return (
    <div className="notes-review">
      <div className="notes-review-bar">
        <span>
          <strong>{pending.created ? t("Written") : t("Changed")}</strong> {t("by {authors}", { authors })} ·{" "}
          {rel === "now" ? t("now") : rel} · {t("not reviewed")}
        </span>
        <button onClick={() => setOpen((o) => !o)}>{open ? t("Hide changes") : t("View changes")}</button>
        <button disabled={busy} onClick={() => void run(onDiscard)}>
          {t("Discard")}
        </button>
        <button className="primary" disabled={busy} onClick={() => void run(() => onApprove(pending.upto))}>
          {t("Approve")}
        </button>
      </div>
      {open && data && (
        <>
          {data.editedSince && <div className="notes-review-hint">{t("Includes your own edits made afterwards.")}</div>}
          <div className="notes-review-diff">
            {lines.map((l, i) => (
              <div key={i} className={`diff-line diff-${l.kind}`}>
                <span className="diff-marker">{l.kind === "add" ? "+" : l.kind === "del" ? "-" : " "}</span>
                <span className="diff-text">{l.text || " "}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
