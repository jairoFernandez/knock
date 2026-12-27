// App-wide preferences (theme, accent, language): kept in localStorage and
// applied as CSS variables on <html>. A tiny external store so any component
// can subscribe with usePreferences().

import { useSyncExternalStore } from "react";

export type ThemeMode = "system" | "dark" | "light";
export type ThemeBase = "dark" | "light";
export type LanguagePref = "system" | "en" | "es";
export type ContentWidth = "narrow" | "wide";

export interface Preferences {
  mode: ThemeMode;
  darkTheme: string;
  lightTheme: string;
  /** Overrides the theme's accent; null keeps the theme's own. */
  accent: string | null;
  language: LanguagePref;
  /** Max width of inner content (notes, dashboard...): narrow is the default. */
  contentWidth: ContentWidth;
}

export interface ThemeDef {
  id: string;
  name: string;
  base: ThemeBase;
  tokens: Record<string, string>;
}

const DARK_SHARED = {
  "--ok": "#75d76b",
  "--err": "#e36572",
  "--warn": "#e0a04a",
  "--info": "#7aa2ff",
  "--on-accent": "#ffffff",
  "--overlay-1": "rgba(255, 255, 255, 0.04)",
  "--overlay-2": "rgba(255, 255, 255, 0.07)",
  "--overlay-3": "rgba(255, 255, 255, 0.1)",
  "--shadow": "rgba(0, 0, 0, 0.4)",
  "--backdrop": "rgba(0, 0, 0, 0.5)",
  "--syn-comment": "#6b7080",
  "--syn-keyword": "#c792ea",
  "--syn-string": "#a5d6a7",
  "--syn-number": "#f6b26b",
  "--syn-title": "#82aaff",
  "--syn-type": "#ffcb6b",
  "--syn-attr": "#89ddff",
  "--syn-tag": "#f07178",
};

const LIGHT_SHARED = {
  "--ok": "#2f9e44",
  "--err": "#d0394b",
  "--warn": "#b7791f",
  "--info": "#2f6fd6",
  "--on-accent": "#ffffff",
  "--overlay-1": "rgba(0, 0, 0, 0.035)",
  "--overlay-2": "rgba(0, 0, 0, 0.06)",
  "--overlay-3": "rgba(0, 0, 0, 0.09)",
  "--shadow": "rgba(20, 24, 40, 0.16)",
  "--backdrop": "rgba(20, 24, 40, 0.35)",
  "--syn-comment": "#8a8f9c",
  "--syn-keyword": "#8b3fc9",
  "--syn-string": "#2f7d3a",
  "--syn-number": "#b5591b",
  "--syn-title": "#2f5fcf",
  "--syn-type": "#9a6700",
  "--syn-attr": "#0f7a8a",
  "--syn-tag": "#c2334a",
};

export const THEMES: ThemeDef[] = [
  {
    id: "knock",
    name: "Knock",
    base: "dark",
    tokens: {
      ...DARK_SHARED,
      "--bg": "#1a1b22",
      "--bg-deep": "#16171d",
      "--panel": "#20212a",
      "--panel-2": "#272832",
      "--panel-3": "#2f303b",
      "--border": "#2e2f3a",
      "--border-strong": "#3a3b48",
      "--text": "#d6d8e0",
      "--text-dim": "#8a8c98",
      "--text-faint": "#5d5e6b",
      "--accent": "#8b6cff",
      "--terminal-bg": "#121418",
    },
  },
  {
    id: "midnight",
    name: "Midnight",
    base: "dark",
    tokens: {
      ...DARK_SHARED,
      "--bg": "#0f1420",
      "--bg-deep": "#0b0f18",
      "--panel": "#141a28",
      "--panel-2": "#1a2232",
      "--panel-3": "#222b3d",
      "--border": "#222a3a",
      "--border-strong": "#2e3850",
      "--text": "#d5dcea",
      "--text-dim": "#8592ab",
      "--text-faint": "#586379",
      "--accent": "#5b8ef0",
      "--terminal-bg": "#0a0e16",
    },
  },
  {
    id: "graphite",
    name: "Graphite",
    base: "dark",
    tokens: {
      ...DARK_SHARED,
      "--bg": "#18181a",
      "--bg-deep": "#131315",
      "--panel": "#1f1f22",
      "--panel-2": "#262629",
      "--panel-3": "#2e2e32",
      "--border": "#2c2c30",
      "--border-strong": "#3a3a3f",
      "--text": "#dcdcde",
      "--text-dim": "#8e8e94",
      "--text-faint": "#5f5f66",
      "--accent": "#6ec9d6",
      "--on-accent": "#0f1416",
      "--terminal-bg": "#101012",
    },
  },
  {
    id: "forest",
    name: "Forest",
    base: "dark",
    tokens: {
      ...DARK_SHARED,
      "--bg": "#151c19",
      "--bg-deep": "#111714",
      "--panel": "#1a231f",
      "--panel-2": "#202b26",
      "--panel-3": "#28342e",
      "--border": "#26312b",
      "--border-strong": "#33423a",
      "--text": "#d4e0d8",
      "--text-dim": "#86988d",
      "--text-faint": "#5a6a60",
      "--accent": "#5dc887",
      "--on-accent": "#0d1a12",
      "--terminal-bg": "#0e1411",
    },
  },
  {
    id: "light",
    name: "Light",
    base: "light",
    tokens: {
      ...LIGHT_SHARED,
      "--bg": "#f5f6f8",
      "--bg-deep": "#eceef2",
      "--panel": "#ffffff",
      "--panel-2": "#eef0f3",
      "--panel-3": "#e4e7ec",
      "--border": "#e1e4e9",
      "--border-strong": "#cdd2da",
      "--text": "#1e2129",
      "--text-dim": "#5c6270",
      "--text-faint": "#8f95a3",
      "--accent": "#6a4ff0",
      "--terminal-bg": "#fbfbfc",
    },
  },
  {
    id: "paper",
    name: "Paper",
    base: "light",
    tokens: {
      ...LIGHT_SHARED,
      "--bg": "#f6f1e7",
      "--bg-deep": "#efe7d8",
      "--panel": "#fbf8f1",
      "--panel-2": "#efe8da",
      "--panel-3": "#e6dccb",
      "--border": "#e2d8c5",
      "--border-strong": "#d0c3ab",
      "--text": "#2e2a24",
      "--text-dim": "#6e6557",
      "--text-faint": "#9d9382",
      "--accent": "#b4532a",
      "--terminal-bg": "#fbf8f1",
    },
  },
];

export const ACCENTS = ["#8b6cff", "#5b8ef0", "#6ec9d6", "#5dc887", "#e0a04a", "#e36572", "#d96cd6", "#b4532a"];

const KEY = "knock.preferences";

const DEFAULTS: Preferences = {
  mode: "system",
  darkTheme: "knock",
  lightTheme: "light",
  accent: null,
  language: "system",
  contentWidth: "narrow",
};

function load(): Preferences {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return DEFAULTS;
    const p = JSON.parse(raw) as Partial<Preferences>;
    return {
      mode: p.mode === "dark" || p.mode === "light" ? p.mode : "system",
      darkTheme: THEMES.some((t) => t.id === p.darkTheme && t.base === "dark") ? p.darkTheme! : DEFAULTS.darkTheme,
      lightTheme: THEMES.some((t) => t.id === p.lightTheme && t.base === "light") ? p.lightTheme! : DEFAULTS.lightTheme,
      accent: typeof p.accent === "string" && /^#[0-9a-f]{6}$/i.test(p.accent) ? p.accent : null,
      language: p.language === "en" || p.language === "es" ? p.language : "system",
      contentWidth: p.contentWidth === "wide" ? "wide" : "narrow",
    };
  } catch {
    return DEFAULTS;
  }
}

let current: Preferences = typeof window === "undefined" ? DEFAULTS : load();
const listeners = new Set<() => void>();

function emit() {
  for (const l of listeners) l();
}

export function getPreferences(): Preferences {
  return current;
}

export function setPreferences(patch: Partial<Preferences>) {
  current = { ...current, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(current));
  } catch {
    // stays for this session only
  }
  applyPreferences();
  emit();
}

export function subscribePreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function usePreferences(): Preferences {
  return useSyncExternalStore(subscribePreferences, getPreferences);
}

const darkQuery = typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

export function activeBase(p: Preferences = current): ThemeBase {
  if (p.mode !== "system") return p.mode;
  return darkQuery && !darkQuery.matches ? "light" : "dark";
}

export function activeTheme(p: Preferences = current): ThemeDef {
  const base = activeBase(p);
  const id = base === "dark" ? p.darkTheme : p.lightTheme;
  return THEMES.find((t) => t.id === id) ?? THEMES.find((t) => t.base === base)!;
}

/** The theme's tokens resolved, with accent variants derived from the accent. */
export function resolvedTokens(p: Preferences = current): Record<string, string> {
  const theme = activeTheme(p);
  const tokens = { ...theme.tokens };
  if (p.accent) {
    tokens["--accent"] = p.accent;
    tokens["--on-accent"] = readableOn(p.accent);
  }
  const accent = tokens["--accent"];
  tokens["--accent-hover"] = mix(accent, theme.base === "dark" ? "#ffffff" : "#000000", 0.14);
  tokens["--accent-soft"] = withAlpha(accent, theme.base === "dark" ? 0.18 : 0.14);
  return tokens;
}

function rgb(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a: string, b: string, amount: number): string {
  const [r1, g1, b1] = rgb(a);
  const [r2, g2, b2] = rgb(b);
  const c = (x: number, y: number) => Math.round(x + (y - x) * amount).toString(16).padStart(2, "0");
  return `#${c(r1, r2)}${c(g1, g2)}${c(b1, b2)}`;
}

function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = rgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function readableOn(hex: string): string {
  const [r, g, b] = rgb(hex).map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.45 ? "#111318" : "#ffffff";
}

export function applyPreferences() {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  const theme = activeTheme();
  for (const [k, v] of Object.entries(resolvedTokens())) root.style.setProperty(k, v);
  root.dataset.theme = theme.base;
  root.dataset.themeId = theme.id;
  root.dataset.contentWidth = current.contentWidth;
  root.style.colorScheme = theme.base;
}

darkQuery?.addEventListener("change", () => {
  if (current.mode !== "system") return;
  // A new snapshot, so subscribers re-render with the new base.
  current = { ...current };
  applyPreferences();
  emit();
});
