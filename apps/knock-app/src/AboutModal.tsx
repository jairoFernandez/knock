import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { isCacheUsable, stargazerNotice } from "./stargazers";
import { KnockLogo } from "./KnockLogo";
import { t } from "./i18n";

interface Props {
  repo: string;
  stars: number | null;
  version?: string | null;
  releaseUrl?: string | null;
  onClose: () => void;
}

interface Stargazer {
  login: string;
  avatar_url: string;
  html_url: string;
}

type Tab = "about" | "stargazers";

const CACHE_KEY = "knock.stargazers.cache";
const CACHE_TTL_MS = 60 * 60 * 1000;

interface CacheShape {
  fetched_at: number;
  repo: string;
  users: Stargazer[];
}

function loadCache(
  repo: string,
  allowStale = false,
  total: number | null = null,
): Stargazer[] | null {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CacheShape;
    if (parsed.repo !== repo) return null;
    if (!allowStale && Date.now() - parsed.fetched_at > CACHE_TTL_MS) return null;
    if (!Array.isArray(parsed.users) || parsed.users.length === 0) return null;
    if (!allowStale && !isCacheUsable(parsed.users.length, total)) return null;
    return parsed.users;
  } catch {
    return null;
  }
}

function saveCache(repo: string, users: Stargazer[]): void {
  if (users.length === 0) return;
  try {
    const payload: CacheShape = { fetched_at: Date.now(), repo, users };
    localStorage.setItem(CACHE_KEY, JSON.stringify(payload));
  } catch {
    /* non-fatal */
  }
}

function noticeText(notice: string, listed: number, total: number | null, stale: boolean): string {
  const count = total !== null
    ? t("Showing {listed} of {total}", { listed, total })
    : t("Showing {listed}", { listed });
  if (!notice) return notice;
  return stale
    ? t("{count} from a saved copy — GitHub now requires sign-in to list stargazers.", { count })
    : `${count}.`;
}

function describeGitHubError(resp: Response): string {
  if (resp.status === 401) {
    return t("GitHub requires sign-in to list stargazers");
  }
  const remaining = resp.headers.get("x-ratelimit-remaining");
  if (resp.status === 429 || (resp.status === 403 && remaining === "0")) {
    const reset = Number(resp.headers.get("x-ratelimit-reset"));
    const when = reset > 0 ? t("; resets at {time}", { time: new Date(reset * 1000).toLocaleTimeString() }) : "";
    return t("GitHub {status}: anonymous API rate limit reached (60 requests/hour per IP){when}", { status: resp.status, when });
  }
  return `GitHub ${resp.status}${resp.statusText ? ` ${resp.statusText}` : ""}`;
}

async function getGitHub(url: string): Promise<Response> {
  const init: RequestInit = {
    headers: { Accept: "application/vnd.github+json" },
    credentials: "omit",
  };
  const resp = await fetch(url, init);
  if (resp.status !== 401) return resp;
  return fetch(url, { ...init, cache: "no-store" });
}

async function fetchStargazers(repo: string): Promise<Stargazer[]> {
  const out: Stargazer[] = [];
  let page = 1;
  const perPage = 100;
  const maxPages = 5;
  while (page <= maxPages) {
    const url = `https://api.github.com/repos/${repo}/stargazers?per_page=${perPage}&page=${page}`;
    const resp = await getGitHub(url);
    if (!resp.ok) {
      throw new Error(describeGitHubError(resp));
    }
    const data = (await resp.json()) as Stargazer[];
    if (!Array.isArray(data) || data.length === 0) break;
    for (const u of data) {
      out.push({ login: u.login, avatar_url: u.avatar_url, html_url: u.html_url });
    }
    if (data.length < perPage) break;
    page += 1;
  }
  return out;
}

export function AboutModal({ repo, stars, version, releaseUrl, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("about");
  const [users, setUsers] = useState<Stargazer[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stale, setStale] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    if (tab !== "stargazers" || users !== null) return;
    const cached = loadCache(repo, false, stars);
    if (cached) {
      setUsers(cached);
      return;
    }
    setLoading(true);
    setError(null);
    fetchStargazers(repo)
      .then((u) => {
        setUsers(u);
        saveCache(repo, u);
      })
      .catch((e) => {
        const stale = loadCache(repo, true);
        if (stale) {
          setUsers(stale);
          setStale(true);
        } else setError(e instanceof Error ? e.message : String(e));
      })
      .finally(() => setLoading(false));
  }, [tab, users, repo, stars]);

  async function openUrl(url: string) {
    try {
      await invoke("open_url", { url });
    } catch (e) {
      console.error("open_url failed", e);
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal about-modal" onClick={(e) => e.stopPropagation()}>
        <div className="about-header">
          <div className="about-brand">
            <KnockLogo size={36} />
            <div>
              <h2>Knock</h2>
              <div className="about-sub">
                {t("HTTP client + workspace toolkit")}
                {version && <> · <span className="about-ver">{version}</span></>}
              </div>
            </div>
          </div>
          <button className="about-close" onClick={onClose} aria-label={t("Close")}>×</button>
        </div>

        <div className="about-tabs">
          <button
            className={`about-tab${tab === "about" ? " active" : ""}`}
            onClick={() => setTab("about")}
          >
            {t("What is this?")}
          </button>
          <button
            className={`about-tab${tab === "stargazers" ? " active" : ""}`}
            onClick={() => setTab("stargazers")}
          >
            {t("Stargazers")}{stars !== null ? ` (${stars})` : ""}
          </button>
        </div>

        <div className="about-body">
          {tab === "about" ? (
            <div className="about-content">
              <p>
                <b>Knock</b>{t(" is a git-native HTTP client. Requests live as TOML files inside a workspace you check into your repo — review them in PRs, share them with your team, and diff them like any other source.")}
              </p>
              <ul>
                <li><b>{t("Modular requests")}</b>{t(" — TOML files, fragments, reusable headers.")}</li>
                <li><b>{t("Environments")}</b>{t(" — local/dev/prod with overrides + variables.")}</li>
                <li><b>{t("Flows")}</b>{t(" — chained requests with assertions, run as one.")}</li>
                <li><b>{t("OpenAPI import")}</b>{t(" — scaffold requests from a spec.")}</li>
                <li><b>{t("Kubeconfigs vault")}</b>{t(" — encrypted at rest, decrypted on demand.")}</li>
                <li><b>{t("CLI + desktop app")}</b>{t(" — same workspace format, run anywhere.")}</li>
              </ul>
              <p className="about-cta">
                <button className="link" onClick={() => openUrl(`https://github.com/${repo}`)}>
                  {t("★ Star on GitHub")}
                </button>
                {releaseUrl && (
                  <button className="link" onClick={() => openUrl(releaseUrl)}>
                    {t("Release notes")}
                  </button>
                )}
                <button
                  className="link"
                  onClick={() => openUrl(`https://github.com/${repo}#readme`)}
                >
                  {t("Read the docs")}
                </button>
              </p>
            </div>
          ) : (
            <div className="stargazers-pane">
              {loading && <div className="dim">{t("Loading stargazers…")}</div>}
              {error && (
                <div className="dim">
                  {t("Could not load stargazers ({error}).", { error })}{" "}
                  <button
                    className="link"
                    onClick={() => openUrl(`https://github.com/${repo}/stargazers`)}
                  >
                    {t("See them on GitHub")}
                  </button>
                </div>
              )}
              {users &&
                (() => {
                  const notice = stargazerNotice({
                    listed: users.length,
                    total: stars,
                    stale,
                  });
                  return notice ? (
                    <div className="dim">
                      {noticeText(notice, users.length, stars, stale)}{" "}
                      <button
                        className="link"
                        onClick={() => openUrl(`https://github.com/${repo}/stargazers`)}
                      >
                        {t("See all on GitHub")}
                      </button>
                    </div>
                  ) : null;
                })()}
              {users && users.length === 0 && !loading && (
                <div className="dim">{t("No stargazers yet — be the first ★")}</div>
              )}
              {users && users.length > 0 && (
                <div className="stargazers-grid">
                  {users.map((u) => (
                    <button
                      key={u.login}
                      className="stargazer"
                      title={u.login}
                      onClick={() => openUrl(u.html_url)}
                    >
                      <img src={u.avatar_url} alt={u.login} loading="lazy" />
                      <span>{u.login}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
