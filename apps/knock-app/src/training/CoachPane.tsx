import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { markdownToHtml } from "../notesMarkdown";
import { t } from "../i18n";
import * as api from "./api";
import { COACH_EVENT, type CoachContext, type LlmStatus, type Turn } from "./types";

interface Props {
  /** What the coach is told about the session. */
  context: CoachContext;
  /** Shown above the thread, so it is obvious what the answers are about. */
  subject?: string | null;
  onClose?: () => void;
}

/**
 * Ask the coach about the problem you are on.
 *
 * The reply streams: a model on the user's own machine takes tens of seconds,
 * and a pane that shows nothing until it is done looks broken. Each request
 * carries an id, so an answer the user has already moved past is dropped
 * rather than appended to the wrong question.
 */
export function CoachPane({ context, subject, onClose }: Props) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [draft, setDraft] = useState("");
  const [streaming, setStreaming] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<LlmStatus | null>(null);
  const current = useRef<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  // One listener for the whole pane: tokens are tagged with the request they
  // belong to, which is cheaper than subscribing per question.
  useEffect(() => {
    const unlisten = listen<{ requestId: string; token: string }>(COACH_EVENT, (event) => {
      if (event.payload.requestId !== current.current) return;
      setStreaming((prev) => prev + event.payload.token);
    });
    return () => {
      void unlisten.then((off) => off());
    };
  }, []);

  useEffect(() => {
    api.llmStatus().then(setStatus, () => setStatus(null));
  }, []);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [turns, streaming]);

  async function ask() {
    const question = draft.trim();
    if (!question || pending) return;
    const history: Turn[] = [...turns, { role: "user", content: question }];
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    current.current = id;
    setTurns(history);
    setDraft("");
    setStreaming("");
    setPending(true);
    setError(null);
    try {
      const reply = await api.coachAsk(id, history, context);
      // A reply that arrived after the user cleared the thread belongs nowhere.
      if (current.current !== id) return;
      setTurns([...history, { role: "assistant", content: reply }]);
    } catch (e) {
      if (current.current === id) setError(String(e));
    } finally {
      if (current.current === id) {
        setStreaming("");
        setPending(false);
      }
    }
  }

  return (
    <div className="coach">
      <div className="coach-head">
        <h3>{t("Coach")}</h3>
        {subject && <span className="coach-subject">{subject}</span>}
        <span className={`coach-status${status?.ok ? " ok" : " off"}`} title={status?.url}>
          {status?.ok ? status.model : t("no model")}
        </span>
        {turns.length > 0 && (
          <button
            className="train-inline-btn"
            onClick={() => {
              current.current = null;
              setTurns([]);
              setStreaming("");
              setPending(false);
            }}
          >
            {t("clear")}
          </button>
        )}
        {onClose && (
          <button className="train-inline-btn" onClick={onClose}>
            {t("close")}
          </button>
        )}
      </div>

      <div className="coach-thread">
        {turns.length === 0 && !pending && (
          <p className="coach-empty">
            {context.problemId
              ? t("Ask about the approach, the complexity, or why your attempt is wrong. The coach can see the statement, the reference solution and what you have written.")
              : t("Ask anything about algorithms and data structures.")}
          </p>
        )}
        {turns.map((turn, i) => (
          <div key={i} className={`coach-turn ${turn.role}`}>
            {turn.role === "assistant" ? (
              <div
                className="note-rendered"
                dangerouslySetInnerHTML={{ __html: markdownToHtml(turn.content) }}
              />
            ) : (
              <p>{turn.content}</p>
            )}
          </div>
        ))}
        {pending && (
          <div className="coach-turn assistant pending">
            {streaming ? (
              <div
                className="note-rendered"
                dangerouslySetInnerHTML={{ __html: markdownToHtml(streaming) }}
              />
            ) : (
              <p className="coach-waiting">{t("thinking…")}</p>
            )}
          </div>
        )}
        {error && <div className="train-error">{error}</div>}
        <div ref={bottom} />
      </div>

      <div className="coach-ask">
        <textarea
          value={draft}
          placeholder={t("Ask the coach… (Cmd/Ctrl+Enter to send)")}
          rows={2}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              void ask();
            }
          }}
        />
        <button className="primary" disabled={pending || !draft.trim()} onClick={() => void ask()}>
          {pending ? t("asking…") : t("Ask")}
        </button>
      </div>
    </div>
  );
}
