import { useMemo, useState } from "react";
import { writeClipboard } from "./clipboard";
import type { ResponseDto } from "./types";
import { statusClass, statusText } from "./statusText";
import { JsonTree } from "./JsonTree";
import { selectJson } from "./jsonSelect";
import { t } from "./i18n";

interface Props {
  response: ResponseDto;
  history?: { response: ResponseDto; at: number }[];
  activeIdx?: number;
  activeAt?: number | null;
  onSelectRun?: (idx: number) => void;
  onClearHistory?: () => void;
}

function timeAgo(ms: number): string {
  const diff = Math.floor((Date.now() - ms) / 1000);
  if (diff < 5) return t("now");
  if (diff < 60) return t("{n}s ago", { n: diff });
  if (diff < 3600) return t("{n}m ago", { n: Math.floor(diff / 60) });
  if (diff < 86400) return t("{n}h ago", { n: Math.floor(diff / 3600) });
  return t("{n}d ago", { n: Math.floor(diff / 86400) });
}

function shortStatusClass(code: number): string {
  if (code >= 200 && code < 300) return "ok";
  if (code >= 300 && code < 400) return "redirect";
  if (code >= 400 && code < 500) return "client-err";
  if (code >= 500) return "server-err";
  return "neutral";
}

type Tab = "body" | "headers" | "info";

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function decodeUtf8(b64: string): string {
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(base64ToBytes(b64));
  } catch {
    return "";
  }
}

function bareContentType(ct: string): string {
  return ct.split(";")[0].trim().toLowerCase();
}

function isImage(ct: string): boolean {
  return bareContentType(ct).startsWith("image/");
}

function useCopy(): { copy: (text: string) => void; copied: boolean } {
  const [copied, setCopied] = useState(false);
  function copy(text: string) {
    writeClipboard(text)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      })
      .catch(() => {
        /* clipboard blocked */
      });
  }
  return { copy, copied };
}

function CopyButton({
  text,
  label = "Copy",
  title,
  compact = false,
}: {
  text: string | (() => string);
  label?: string;
  title?: string;
  compact?: boolean;
}) {
  const { copy, copied } = useCopy();
  return (
    <button
      type="button"
      onClick={() => copy(typeof text === "function" ? text() : text)}
      title={title ?? t("Copy to clipboard")}
      className="resp-copy-btn"
      style={{
        fontSize: compact ? 10 : 11,
        padding: compact ? "2px 6px" : "3px 8px",
      }}
    >
      {copied ? t("Copied!") : t(label)}
    </button>
  );
}

function isText(ct: string): boolean {
  const bare = bareContentType(ct);
  return (
    bare.startsWith("text/") ||
    bare === "application/json" ||
    bare === "application/xml" ||
    bare === "application/javascript" ||
    bare === "application/x-www-form-urlencoded" ||
    bare.endsWith("+json") ||
    bare.endsWith("+xml")
  );
}

export function ResponseView({
  response,
  history = [],
  activeIdx = 0,
  activeAt = null,
  onSelectRun,
  onClearHistory,
}: Props) {
  const [tab, setTab] = useState<Tab>("body");
  const [viewMode, setViewMode] = useState<"auto" | "text" | "raw">("auto");
  const contentType = useMemo(
    () => response.headers.find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "",
    [response],
  );
  const size = useMemo(() => byteSize(response.bodyBase64), [response.bodyBase64]);
  const bodyText = useMemo(() => decodeUtf8(response.bodyBase64), [response.bodyBase64]);

  return (
    <div className="response-view">
      <div className="resp-statusline">
        <span className={`resp-code ${statusClass(response.status)}`}>{response.status}</span>
        <span className="resp-text">{statusText(response.status)}</span>
        <span className="resp-meta">
          {response.elapsedMs} ms · {size}
          {activeAt !== null && history.length > 1 && (
            <span className="resp-when"> · {timeAgo(activeAt)}</span>
          )}
        </span>
        <span style={{ marginLeft: "auto", display: "flex", gap: 4 }}>
          <CopyButton
            text={() => bodyText}
            label={t("Copy body")}
            title={t("Copy response body as text")}
            compact
          />
          <CopyButton
            text={() => formatAll(response, bodyText)}
            label={t("Copy all")}
            title={t("Copy status, headers, body")}
            compact
          />
        </span>
      </div>

      {history.length > 1 && (
        <div className="resp-history">
          <span className="resp-history-label">{t("History")}</span>
          <div className="resp-history-list">
            {history.map((run, idx) => ({ run, idx })).reverse().map(({ run, idx }) => (
              <button
                key={idx}
                className={`resp-history-chip ${idx === activeIdx ? "active" : ""} ${shortStatusClass(run.response.status)}`}
                onClick={() => onSelectRun?.(idx)}
                title={t("Run #{n} · {status} · {when}", { n: idx + 1, status: run.response.status, when: new Date(run.at).toLocaleString() })}
              >
                {run.response.status}
              </button>
            ))}
          </div>
          {onClearHistory && (
            <button
              className="resp-history-clear"
              onClick={onClearHistory}
              title={t("Clear history")}
            >
              {t("clear")}
            </button>
          )}
        </div>
      )}

      <div className="tab-strip">
        <button className={tab === "body" ? "tab active" : "tab"} onClick={() => setTab("body")}>
          {t("Body")}
        </button>
        <button className={tab === "headers" ? "tab active" : "tab"} onClick={() => setTab("headers")}>
          {t("Headers")} <span className="badge">{response.headers.length}</span>
        </button>
        <button className={tab === "info" ? "tab active" : "tab"} onClick={() => setTab("info")}>
          {t("Info")}
        </button>

        {tab === "body" && (
          <div className="view-mode-toggle">
            <button
              className={viewMode === "auto" ? "active" : ""}
              onClick={() => setViewMode("auto")}
              title={t("Auto: render image/json/text")}
            >
              {t("Auto")}
            </button>
            <button
              className={viewMode === "text" ? "active" : ""}
              onClick={() => setViewMode("text")}
              title={t("Force text decode")}
            >
              {t("Text")}
            </button>
            <button
              className={viewMode === "raw" ? "active" : ""}
              onClick={() => setViewMode("raw")}
              title={t("Raw base64")}
            >
              {t("Raw")}
            </button>
          </div>
        )}
      </div>

      <div className="tab-body resp-tab-body">
        {tab === "body" && (
          <BodyPane response={response} contentType={contentType} mode={viewMode} />
        )}
        {tab === "headers" && <HeadersPane response={response} />}
        {tab === "info" && <InfoPane response={response} contentType={contentType} size={size} />}
      </div>
    </div>
  );
}

interface BodyPaneProps {
  response: ResponseDto;
  contentType: string;
  mode: "auto" | "text" | "raw";
}

function BodyPane({ response, contentType, mode }: BodyPaneProps) {
  if (mode === "raw") {
    return <pre className="raw-base64">{response.bodyBase64}</pre>;
  }

  if (mode === "auto" && isImage(contentType)) {
    const ct = bareContentType(contentType);
    return (
      <div className="image-body">
        <img
          src={`data:${ct};base64,${response.bodyBase64}`}
          alt={t("Response image")}
        />
        <div className="image-meta">
          <span>{ct}</span>
        </div>
      </div>
    );
  }

  if (mode === "auto" && !isText(contentType) && contentType !== "") {
    return (
      <div className="binary-body">
        <div className="binary-icon">⌀</div>
        <div className="binary-text">
          <div>{t("Binary response")} · {bareContentType(contentType)}</div>
          <div className="binary-hint">{t("Switch to Raw to see the base64.")}</div>
        </div>
      </div>
    );
  }

  const text = decodeUtf8(response.bodyBase64);
  const isJson =
    bareContentType(contentType) === "application/json" ||
    bareContentType(contentType).endsWith("+json");
  if (isJson) {
    try {
      const parsed = JSON.parse(text);
      return <JsonBody value={parsed} />;
    } catch {
      /* fall through */
    }
  }
  return <pre>{text}</pre>;
}

function JsonBody({ value }: { value: unknown }) {
  const [view, setView] = useState<"tree" | "pretty">("tree");
  const [selector, setSelector] = useState("");

  const selected = useMemo(() => {
    if (!selector.trim()) return { value, isFiltered: false, error: null as string | null };
    try {
      const matches = selectJson(value, selector);
      if (matches.length === 0) return { value: [], isFiltered: true, error: null };
      if (matches.length === 1) return { value: matches[0].value, isFiltered: true, error: null };
      return {
        value: Object.fromEntries(matches.map((m) => [m.path, m.value])),
        isFiltered: true,
        error: null,
      };
    } catch (e) {
      return { value, isFiltered: false, error: String(e) };
    }
  }, [value, selector]);

  const display = selected.value;
  const selErr = selected.error;

  return (
    <div className="json-body-wrap">
      <div className="json-toolbar">
        <input
          className="json-selector"
          type="text"
          value={selector}
          onChange={(e) => setSelector(e.target.value)}
          placeholder={t("selector e.g. results[*].name, *.url, **.id")}
          spellCheck={false}
        />
        <div className="json-view-toggle">
          <button
            className={view === "tree" ? "active" : ""}
            onClick={() => setView("tree")}
            title={t("Collapsible tree")}
          >
            {t("Tree")}
          </button>
          <button
            className={view === "pretty" ? "active" : ""}
            onClick={() => setView("pretty")}
            title={t("Pretty-printed JSON")}
          >
            {t("Pretty")}
          </button>
        </div>
        <CopyButton
          text={() => JSON.stringify(display, null, 2)}
          label={t("Copy JSON")}
          title={selected.isFiltered ? t("Copy filtered JSON") : t("Copy JSON")}
          compact
        />
      </div>
      {selErr && <div className="json-sel-err">{selErr}</div>}
      {selected.isFiltered && Array.isArray(display) && display.length === 0 && (
        <div className="json-sel-empty">{t("no matches")}</div>
      )}
      <div className="json-body-content">
        {view === "tree" ? (
          <JsonTree value={display} />
        ) : (
          <pre
            className="json-body"
            dangerouslySetInnerHTML={{
              __html: highlightJson(JSON.stringify(display, null, 2)),
            }}
          />
        )}
      </div>
    </div>
  );
}

function HeadersPane({ response }: { response: ResponseDto }) {
  const headerText = response.headers.map(([k, v]) => `${k}: ${v}`).join("\n");
  return (
    <div className="resp-headers">
      <div style={{ display: "flex", justifyContent: "flex-end", padding: "4px 8px" }}>
        <CopyButton text={headerText} label={t("Copy headers")} compact />
      </div>
      {response.headers.map(([k, v], i) => (
        <div className="resp-header-row" key={i}>
          <span className="resp-header-key">{k}</span>
          <span className="resp-header-value">{v}</span>
          <CopyButton text={v} label="⧉" title={t("Copy \"{key}\"", { key: k })} compact />
        </div>
      ))}
    </div>
  );
}

function InfoPane({
  response,
  contentType,
  size,
}: {
  response: ResponseDto;
  contentType: string;
  size: string;
}) {
  const rows: [string, string][] = [
    ["Status", `${response.status} ${statusText(response.status)}`],
    ["Method", response.method],
    ["URL", response.url],
    ["Elapsed", `${response.elapsedMs} ms`],
    ["Content-Type", contentType || t("(none)")],
    ["Body size", size],
  ];
  return (
    <div className="resp-info">
      {rows.map(([k, v], i) => (
        <div className="info-row" key={i}>
          <span className="info-key">{t(k)}</span>
          <span className="info-value">{v}</span>
        </div>
      ))}
    </div>
  );
}

function formatAll(response: ResponseDto, bodyText: string): string {
  const headerLines = response.headers
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
  return `${response.method} ${response.url}\n${response.status} ${statusText(response.status)}\n${headerLines}\n\n${bodyText}`;
}

function byteSize(b64: string): string {
  const bytes = Math.floor((b64.length * 3) / 4) - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function highlightJson(json: string): string {
  const escaped = escapeHtml(json);
  return escaped.replace(
    /("(\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(\.\d+)?([eE][+-]?\d+)?)/g,
    (match) => {
      let cls = "json-num";
      if (/^"/.test(match)) {
        cls = /:$/.test(match) ? "json-key" : "json-str";
      } else if (/true|false/.test(match)) {
        cls = "json-bool";
      } else if (/null/.test(match)) {
        cls = "json-null";
      }
      return `<span class="${cls}">${match}</span>`;
    },
  );
}
