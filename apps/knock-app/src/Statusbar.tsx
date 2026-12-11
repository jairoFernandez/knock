import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { AboutModal } from "./AboutModal";
import { AgentsModal } from "./AgentsModal";
import { ConfirmDialog } from "./ConfirmDialog";
import { syncCli, type CliStatus } from "./cliSync";
import { t } from "./i18n";
import { SettingsModal } from "./SettingsModal";

interface Props {
  workspaceRoot?: string | null;
  workspaceName?: string | null;
  envName?: string | null;
  hint?: string | null;
  scale?: number;
  onScaleChange?: (v: number) => void;
  onOpenShell?: () => void;
}

const IS_MAC_UI = typeof navigator !== "undefined" && /mac/i.test(navigator.platform || navigator.userAgent);

export const SCALE_MIN = 0.7;
export const SCALE_MAX = 1.8;
export const SCALE_STEP = 0.1;

export function clampScale(v: number): number {
  if (!Number.isFinite(v)) return 1;
  return Math.min(SCALE_MAX, Math.max(SCALE_MIN, Math.round(v * 100) / 100));
}

function ZoomControl({ scale, onChange }: { scale: number; onChange: (v: number) => void }) {
  const pct = Math.round(scale * 100);
  return (
    <div className="statusbar-item zoom" title={t("UI text size (Cmd/Ctrl +/-/0)")}>
      <button
        className="zoom-btn"
        onClick={() => onChange(clampScale(scale - SCALE_STEP))}
        disabled={scale <= SCALE_MIN + 1e-3}
        aria-label={t("Decrease text size")}
      >−</button>
      <button
        className="zoom-pct"
        onClick={() => onChange(1)}
        title={t("Reset to 100%")}
      >{pct}%</button>
      <button
        className="zoom-btn"
        onClick={() => onChange(clampScale(scale + SCALE_STEP))}
        disabled={scale >= SCALE_MAX - 1e-3}
        aria-label={t("Increase text size")}
      >+</button>
    </div>
  );
}

const REPO = "jairoFernandez/knock";
const REPO_URL = `https://github.com/${REPO}`;

interface RepoMeta {
  stars: number | null;
}

interface VersionInfo {
  version: string;
  commit: string;
  commitShort: string;
  commitUrl: string;
  releaseUrl: string;
}

interface UpdateStatus {
  current: string;
  latest: string;
  tag: string;
  newer: boolean;
  publishedAt: string | null;
  body: string;
}

type UpdatePhase =
  | "idle"
  | "downloading"
  | "installing"
  | "installed"
  | "handoff"
  | "error";

interface DownloadedAsset {
  path: string;
  name: string;
  kind: string;
}

interface AppliedUpdate {
  installedTo: string;
  needsRestart: boolean;
  handedOff: boolean;
}

interface DownloadProgress {
  downloaded: number;
  total: number | null;
}

const DOWNLOAD_PROGRESS_EVENT = "update://download-progress";
const UPDATE_STATUS_EVENT = "update://status";
/** Fallback poll; the backend watcher is what really keeps this current. */
const UPDATE_POLL_MS = 30 * 60 * 1000;
/** Floor between two checks, so focusing the window repeatedly costs nothing. */
const UPDATE_MIN_GAP_MS = 5 * 60 * 1000;

function UpdateBadge() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [phase, setPhase] = useState<UpdatePhase>("idle");
  const [percent, setPercent] = useState<number | null>(null);
  const [installedTo, setInstalledTo] = useState<string | null>(null);
  const [askRestart, setAskRestart] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [failedStage, setFailedStage] = useState<"download" | "install" | null>(
    null,
  );
  const running = useRef(false);

  useEffect(() => {
    let cancelled = false;
    let unlisten: UnlistenFn | undefined;
    let lastCheck = 0;

    async function check(refresh: boolean) {
      // A download or install in flight owns the badge: a poll landing in the
      // middle of it would overwrite what the user is watching.
      if (running.current) return;
      lastCheck = Date.now();
      try {
        const s = await invoke<UpdateStatus>("check_update", { refresh });
        if (!cancelled) setStatus(s);
      } catch (e) {
        console.error("check_update failed", e);
      }
    }

    // Coming back to the window, or back online, is the moment a stale badge
    // is actually looked at — and the moment a throttled timer has just
    // skipped its turn.
    function checkIfStale() {
      if (document.visibilityState === "hidden") return;
      if (Date.now() - lastCheck < UPDATE_MIN_GAP_MS) return;
      void check(true);
    }

    void check(true);
    listen<UpdateStatus>(UPDATE_STATUS_EVENT, (ev) => {
      lastCheck = Date.now();
      if (!cancelled && !running.current) setStatus(ev.payload);
    }).then((fn) => {
      if (cancelled) fn();
      else unlisten = fn;
    });

    const id = setInterval(checkIfStale, UPDATE_POLL_MS);
    window.addEventListener("focus", checkIfStale);
    window.addEventListener("online", checkIfStale);
    document.addEventListener("visibilitychange", checkIfStale);
    return () => {
      cancelled = true;
      clearInterval(id);
      window.removeEventListener("focus", checkIfStale);
      window.removeEventListener("online", checkIfStale);
      document.removeEventListener("visibilitychange", checkIfStale);
      unlisten?.();
    };
  }, []);

  async function runUpdate() {
    if (!status?.newer || running.current) return;
    running.current = true;
    setError(null);
    setFailedStage(null);
    setPercent(0);
    setPhase("downloading");
    let unlisten: UnlistenFn | undefined;
    let stage: "download" | "install" = "download";
    try {
      unlisten = await listen<DownloadProgress>(DOWNLOAD_PROGRESS_EVENT, (ev) => {
        const { downloaded, total } = ev.payload;
        setPercent(
          total && total > 0
            ? Math.min(100, Math.round((downloaded / total) * 100))
            : null,
        );
      });
      const asset = await invoke<DownloadedAsset>("download_app_update", {});
      stage = "install";
      setPhase("installing");
      const applied = await invoke<AppliedUpdate>("apply_app_update", { asset });
      if (applied.handedOff) {
        setPhase("handoff");
        return;
      }
      setInstalledTo(applied.installedTo);
      setPhase("installed");
      setAskRestart(true);
    } catch (e) {
      console.error("update failed", e);
      setError(String(e));
      setFailedStage(stage);
      setPhase("error");
    } finally {
      unlisten?.();
      running.current = false;
    }
  }

  // Last resort when the in-app install cannot write the bundle: the same
  // curl | bash script the website documents, in a real terminal.
  async function runInstallerFallback() {
    if (running.current) return;
    running.current = true;
    try {
      await invoke("run_app_installer", { target: "app" });
      setError(null);
      setFailedStage(null);
      setPhase("handoff");
    } catch (e) {
      console.error("run_app_installer failed", e);
      setError(String(e));
      setFailedStage("install");
      setPhase("error");
    } finally {
      running.current = false;
    }
  }

  async function restartNow() {
    setAskRestart(false);
    try {
      await invoke("relaunch_app", { path: installedTo });
    } catch (e) {
      console.error("relaunch_app failed", e);
      setError(String(e));
      setPhase("error");
    }
  }

  if (!status) return null;
  if (!status.newer && phase === "idle") {
    return (
      <span
        className="statusbar-item update up-to-date"
        title={t("knock {version} is up to date.", { version: status.current })}
      >
        ✓ {t("up to date")}
      </span>
    );
  }

  const busy = phase === "downloading" || phase === "installing";
  const label = (() => {
    switch (phase) {
      case "downloading":
        return percent === null
          ? t("downloading…")
          : t("downloading {percent}%", { percent });
      case "installing":
        return t("installing…");
      case "installed":
        return t("restart to finish");
      case "handoff":
        return t("installer opened");
      case "error":
        return failedStage === "install"
          ? t("install failed — open installer")
          : t("update failed — retry");
      default:
        return t("{version} available", { version: status.latest });
    }
  })();
  const title = (() => {
    switch (phase) {
      case "downloading":
      case "installing":
        return t("Installing knock {version}. Keep the app open.", { version: status.latest });
      case "installed":
        return installedTo
          ? t("knock {version} is installed at {path}. Click to restart.", { version: status.latest, path: installedTo })
          : t("knock {version} is installed. Click to restart.", { version: status.latest });
      case "handoff":
        return t("The system installer is open — finish there, then restart this app.");
      case "error":
        return failedStage === "install"
          ? t("Could not install the update here: {error}\nClick to run the install script in a terminal instead.", { error: error ?? t("unknown error") })
          : t("Update failed: {error}\nClick to try again.", { error: error ?? t("unknown error") });
      default:
        return t("Update from {current} to {latest}. Click to download and install it.", { current: status.current, latest: status.latest });
    }
  })();
  const onClick = (() => {
    if (busy) return undefined;
    if (phase === "installed") return () => setAskRestart(true);
    if (phase === "handoff") return undefined;
    if (phase === "error") {
      return failedStage === "install" ? runInstallerFallback : runUpdate;
    }
    return runUpdate;
  })();

  return (
    <>
      <button
        className={`statusbar-item update available${phase === "error" ? " error" : ""}${phase === "installed" || phase === "handoff" ? " done" : ""}`}
        onClick={onClick}
        disabled={busy}
        title={title}
      >
        ⬆ {label}
      </button>
      {askRestart && (
        <ConfirmDialog
          title={t("Update installed")}
          message={
            installedTo
              ? t("knock {version} is ready at {path}. Restart now to use it?", { version: status.latest, path: installedTo })
              : t("knock {version} is ready. Restart now to use it?", { version: status.latest })
          }
          confirmLabel={t("Restart now")}
          cancelLabel={t("Later")}
          danger={false}
          onConfirm={restartNow}
          onCancel={() => setAskRestart(false)}
        />
      )}
    </>
  );
}

/** Says what happened with the CLI at startup; silent when it was current. */
function CliBadge({ onOpen }: { onOpen: () => void }) {
  const [list, setList] = useState<CliStatus[]>([]);

  useEffect(() => {
    let cancelled = false;
    syncCli().then((l) => {
      if (!cancelled) setList(l);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const behind = list.find((c) => c.state === "outdated" || c.state === "managed");
  const updated = list.find((c) => c.state === "updated");
  const shown = behind ?? updated;
  if (!shown) return null;
  const title = behind
    ? `${t("{path} is {version}.", { path: behind.path, version: behind.version })} ${behind.command ? t("Update it with: {command}", { command: behind.command }) : (behind.error ?? "")}`
    : t("{path} is now {version}. Restart your agent sessions to use it.", { path: shown.path, version: shown.version });
  return (
    <button className={`statusbar-item link cli-sync${behind ? " behind" : ""}`} onClick={onOpen} title={title}>
      {behind ? t("CLI {version} outdated", { version: behind.version }) : t("CLI updated to {version}", { version: shown.version })}
    </button>
  );
}

interface SystemStats {
  cpuPercent: number;
  memUsed: number;
  memTotal: number;
  appMem: number;
  appCpu: number;
  cores: number;
}

function fmtBytes(b: number): string {
  if (b < 1024) return `${b} B`;
  const kb = b / 1024;
  if (kb < 1024) return `${kb.toFixed(0)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(0)} MB`;
  return `${(mb / 1024).toFixed(1)} GB`;
}

function PerfBadge() {
  const [expanded, setExpanded] = useState(false);
  const [stats, setStats] = useState<SystemStats | null>(null);

  useEffect(() => {
    if (!expanded) return;
    let cancelled = false;
    async function tick() {
      try {
        const s = await invoke<SystemStats>("get_system_stats");
        if (!cancelled) setStats(s);
      } catch {
        /* non-fatal */
      }
    }
    tick();
    const id = setInterval(tick, 2000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [expanded]);

  return (
    <button
      className={`statusbar-item perf${expanded ? " expanded" : ""}`}
      onClick={() => setExpanded((v) => !v)}
      title={expanded ? t("Hide system and app stats") : t("Show system and app stats")}
    >
      <span className="perf-glyph">{expanded ? "▾" : "▸"}</span>
      <span>perf</span>
      {expanded && stats && (
        <>
          <span className="perf-stat">
            sys cpu {stats.cpuPercent.toFixed(0)}%
          </span>
          <span className="perf-stat">
            sys mem {fmtBytes(stats.memUsed)}/{fmtBytes(stats.memTotal)}
          </span>
          <span className="perf-stat">
            app cpu {stats.appCpu.toFixed(0)}%
          </span>
          <span className="perf-stat">
            app mem {fmtBytes(stats.appMem)}
          </span>
        </>
      )}
    </button>
  );
}

export function Statusbar({
  workspaceRoot,
  workspaceName,
  envName,
  hint,
  scale,
  onScaleChange,
  onOpenShell,
}: Props) {
  const [meta, setMeta] = useState<RepoMeta>({ stars: null });
  const [version, setVersion] = useState<VersionInfo | null>(null);
  const [showAbout, setShowAbout] = useState(false);
  const [showAgents, setShowAgents] = useState(false);
  const [showSettings, setShowSettings] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setShowSettings((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch(`https://api.github.com/repos/${REPO}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled || !j) return;
        if (typeof j.stargazers_count === "number") {
          setMeta({ stars: j.stargazers_count });
        }
      })
      .catch(() => {
        /* offline ok */
      });
    invoke<VersionInfo>("version_info")
      .then((v) => {
        if (!cancelled) setVersion(v);
      })
      .catch((e) => console.error("version_info failed", e));
    return () => {
      cancelled = true;
    };
  }, []);

  async function openRepo() {
    try {
      await invoke("open_url", { url: REPO_URL });
    } catch (e) {
      console.error("open_url failed", e);
    }
  }

  function openAbout() {
    setShowAbout(true);
  }

  async function openVersion() {
    if (!version) return;
    try {
      await invoke("open_url", { url: version.releaseUrl });
    } catch (e) {
      console.error("open_url failed", e);
    }
  }

  async function openCommit() {
    if (!version) return;
    try {
      await invoke("open_url", { url: version.commitUrl });
    } catch (e) {
      console.error("open_url failed", e);
    }
  }

  return (
    <div className="statusbar">
      <div className="statusbar-left">
        {onOpenShell && (
          <button
            className="statusbar-item link"
            onClick={onOpenShell}
            title={t("Open a new shell in the bottom dock")}
          >
            shell
          </button>
        )}
        {workspaceRoot ? (
          <>
            <span className="statusbar-item" title={workspaceRoot}>
              ◆ {workspaceName ?? workspaceRoot.split("/").pop()}
            </span>
            {envName && (
              <span className="statusbar-item dim" title={t("Active environment")}>
                env: {envName}
              </span>
            )}
          </>
        ) : (
          <span className="statusbar-item dim">{t("no workspace")}</span>
        )}
        {hint && <span className="statusbar-item dim">{hint}</span>}
      </div>
      <div className="statusbar-right">
        {scale !== undefined && onScaleChange && (
          <ZoomControl scale={scale} onChange={onScaleChange} />
        )}
        <PerfBadge />
        <UpdateBadge />
        {version && (
          <span
            className="statusbar-item version"
            title={t("Version {version} · commit {commit}", { version: version.version, commit: version.commit })}
          >
            <button
              className="version-tag"
              onClick={openVersion}
              title={t("Open release {version} on GitHub", { version: version.version })}
            >
              {version.version}
            </button>
            <button
              className="version-commit"
              onClick={openCommit}
              title={t("Open commit {commit} on GitHub", { commit: version.commit })}
            >
              @{version.commitShort}
            </button>
          </span>
        )}
        <CliBadge onOpen={() => setShowAgents(true)} />
        <button
          className="statusbar-item link agents-entry"
          onClick={() => setShowAgents(true)}
          title={t("Use Knock from Claude Code, Codex or Cursor")}
        >
          ✦ {t("Agents")}
        </button>
        <button
          className="statusbar-item link"
          onClick={openAbout}
          title={t("About Knock + stargazers")}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="currentColor" aria-hidden>
            <path d="M8 0C3.58 0 0 3.58 0 8a8 8 0 005.47 7.59c.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82a7.42 7.42 0 014 0c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0016 8c0-4.42-3.58-8-8-8z"/>
          </svg>
          <span>{meta.stars !== null ? `★ ${meta.stars}` : t("About")}</span>
        </button>
        <button
          className="statusbar-item link dim"
          onClick={openRepo}
          title={t("Open repository on GitHub")}
        >
          {t("repo")} →
        </button>
        <button
          className="statusbar-item link"
          onClick={() => setShowSettings(true)}
          title={t("Preferences: theme and language ({shortcut})", { shortcut: IS_MAC_UI ? "⌘," : "Ctrl+," })}
          aria-label={t("Preferences")}
        >
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden>
            <circle cx="8" cy="8" r="2.2" stroke="currentColor" strokeWidth="1.4" />
            <path
              d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M3.4 12.6l1.4-1.4M11.2 4.8l1.4-1.4"
              stroke="currentColor"
              strokeWidth="1.4"
              strokeLinecap="round"
            />
          </svg>
        </button>
        <span className="statusbar-item dim">{t("Made with ♥")}</span>
      </div>
      {showAgents && (
        <AgentsModal
          workspaceRoot={workspaceRoot ?? null}
          onClose={() => setShowAgents(false)}
        />
      )}
      {showSettings && <SettingsModal onClose={() => setShowSettings(false)} />}
      {showAbout && (
        <AboutModal
          repo={REPO}
          stars={meta.stars}
          version={version?.version ?? null}
          releaseUrl={version?.releaseUrl ?? null}
          onClose={() => setShowAbout(false)}
        />
      )}
    </div>
  );
}
