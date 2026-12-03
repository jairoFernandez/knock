import { useMemo, useState } from "react";
import { t, tn } from "../i18n";
import { analyzePassword } from "../security/password";
import { LocalOnlyNote } from "./securityUi";

const DURATION_UNITS: Record<string, [string, string]> = {
  year: ["{count} year", "{count} years"],
  month: ["{count} month", "{count} months"],
  day: ["{count} day", "{count} days"],
  hour: ["{count} hour", "{count} hours"],
  minute: ["{count} minute", "{count} minutes"],
  second: ["{count} second", "{count} seconds"],
};

function displayDuration(d: string): string {
  const m = d.match(/^(\d+) (year|month|day|hour|minute|second)s?$/);
  if (m) {
    const [one, many] = DURATION_UNITS[m[2]];
    return tn(Number(m[1]), one, many);
  }
  const k = d.match(/^(\d+)k years$/);
  if (k) return t("{count}k years", { count: k[1] });
  const mil = d.match(/^(\d+) million years$/);
  if (mil) return t("{count} million years", { count: mil[1] });
  return t(d);
}

const SCORE_TONE = ["bad", "bad", "warn", "ok", "ok"] as const;

export function PasswordTool() {
  // Never persisted.
  const [pw, setPw] = useState("");
  const [show, setShow] = useState(false);
  const report = useMemo(() => (pw ? analyzePassword(pw) : null), [pw]);

  return (
    <>
      <div className="tools-output-header">
        <span>{t("Password")}</span>
        <label className="tools-checkbox">
          <input type="checkbox" checked={show} onChange={(e) => setShow(e.target.checked)} />
          {t("show")}
        </label>
      </div>
      <input
        type={show ? "text" : "password"}
        className="tools-input"
        value={pw}
        onChange={(e) => setPw(e.target.value)}
        placeholder={t("Type a password to estimate its strength")}
        spellCheck={false}
        autoComplete="off"
      />
      {report && (
        <>
          <div className="sec-meter" aria-label={t("Strength {label}", { label: t(report.label) })}>
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} className={i <= report.score ? `on ${SCORE_TONE[report.score]}` : ""} />
            ))}
          </div>
          <div className="sec-meter-label">
            <strong className={SCORE_TONE[report.score]}>{t(report.label)}</strong>
            <span>
              {t("~{bits} bits · {chars} chars · charset {size}", { bits: report.bits, chars: [...pw].length, size: report.charsetSize })}
            </span>
          </div>
          {report.warnings.length > 0 && (
            <ul className="sec-warnings">
              {report.warnings.map((w) => (
                <li key={w}>{t(w)}</li>
              ))}
            </ul>
          )}
          <table className="tools-table sec-crack">
            <thead>
              <tr>
                <th>{t("Attack")}</th>
                <th>{t("Time to crack")}</th>
              </tr>
            </thead>
            <tbody>
              {report.crackTimes.map((c) => (
                <tr key={c.scenario}>
                  <td>{t(c.scenario)}</td>
                  <td>{displayDuration(c.display)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="tools-hint">
            {t("Estimate based on length, character set and common patterns. A random passphrase of 4+ words or 16+ mixed characters is a good target; reuse across sites matters more than any score.")}
          </div>
        </>
      )}
      <LocalOnlyNote />
    </>
  );
}
