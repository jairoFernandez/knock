import { useMemo, useState } from "react";
import { t } from "../i18n";
import { analyzeQuantumReadiness, type QuantumStatus } from "../security/quantum";
import { LocalOnlyNote } from "./securityUi";

const STATUS_LABEL: Record<QuantumStatus, string> = {
  pq: "PQ-safe",
  hybrid: "Hybrid",
  ok: "OK",
  weakened: "Weakened",
  vulnerable: "Quantum-vulnerable",
  broken: "Broken",
};

const STATUS_CLASS: Record<QuantumStatus, string> = {
  pq: "sec-pq",
  hybrid: "sec-pq",
  ok: "sec-pq",
  weakened: "sec-low",
  vulnerable: "sec-medium",
  broken: "sec-high",
};

const VERDICT: Record<string, { cls: string; text: string }> = {
  ready: { cls: "sec-ok", text: "✓ Every public-key algorithm found is post-quantum or hybrid." },
  partial: { cls: "tools-warning", text: "Mixed: some post-quantum algorithms, but classical ones are still in use." },
  vulnerable: { cls: "tools-error", text: "No post-quantum protection: everything found is breakable by a quantum computer." },
};

export function QuantumAuditTool() {
  // Not persisted: input may hold private keys.
  const [text, setText] = useState("");
  const report = useMemo(() => analyzeQuantumReadiness(text), [text]);
  const verdict = VERDICT[report.verdict];

  return (
    <>
      <label className="tools-label">{t("Keys, certificates, JWTs, JWKS or TLS / SSH config")}</label>
      <textarea
        className="tools-textarea tools-textarea-tall"
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={t(
          "Paste a certificate or key (PEM), an SSH public key, a JWT, a JWKS, `ssh -Q kex`, an sshd_config, a TLS groups or cipher list…",
        )}
        spellCheck={false}
      />
      {text.trim() && report.verdict === "empty" && report.errors.length === 0 && (
        <div className="tools-hint">{t("No cryptographic algorithms recognised.")}</div>
      )}
      {verdict && <div className={verdict.cls}>{t(verdict.text)}</div>}
      {report.errors.map((e) => (
        <div key={e} className="tools-error">
          {e}
        </div>
      ))}
      {report.findings.length > 0 && (
        <ul className="sec-findings">
          {report.findings.map((f, i) => (
            <li key={`${f.source}-${f.algorithm}-${i}`} className={`sec-finding sec-border-${f.status === "pq" || f.status === "hybrid" || f.status === "ok" ? "pq" : f.severity}`}>
              <div className="sec-finding-head">
                <span className={`sec-chip ${STATUS_CLASS[f.status]}`}>{t(STATUS_LABEL[f.status])}</span>
                <span className="sec-finding-title">
                  {f.algorithm} <span className="sec-finding-loc">· {t(f.role)}</span>
                </span>
                <span className="sec-finding-loc">{t(f.source)}</span>
              </div>
              <div className="sec-finding-detail">{t(f.detail)}</div>
            </li>
          ))}
        </ul>
      )}
      <div className="tools-hint">
        {t(
          "Key exchange is the urgent part: traffic recorded today can be decrypted later. Signatures only need to change before a quantum computer exists.",
        )}
      </div>
      <LocalOnlyNote />
    </>
  );
}
