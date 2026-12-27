import { useEffect } from "react";
import { LANGUAGES, t } from "./i18n";
import {
  ACCENTS,
  activeBase,
  setPreferences,
  THEMES,
  usePreferences,
  type ThemeDef,
  type ThemeMode,
} from "./preferences";

interface Props {
  onClose: () => void;
}

const MODES: { id: ThemeMode; label: string }[] = [
  { id: "system", label: "System" },
  { id: "dark", label: "Dark" },
  { id: "light", label: "Light" },
];

export function SettingsModal({ onClose }: Props) {
  const prefs = usePreferences();
  const base = activeBase(prefs);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  function pickTheme(theme: ThemeDef) {
    const patch = theme.base === "dark" ? { darkTheme: theme.id } : { lightTheme: theme.id };
    // In system mode the card only sets the palette for that base; otherwise
    // picking a card of the other base switches to it.
    setPreferences(prefs.mode === "system" ? patch : { ...patch, mode: theme.base });
  }

  function themeCard(theme: ThemeDef) {
    const selected = theme.base === "dark" ? prefs.darkTheme === theme.id : prefs.lightTheme === theme.id;
    const live = selected && theme.base === base;
    const tk = theme.tokens;
    return (
      <button
        key={theme.id}
        type="button"
        className={`settings-theme${selected ? " selected" : ""}${live ? " live" : ""}`}
        onClick={() => pickTheme(theme)}
        aria-pressed={selected}
      >
        <span className="settings-theme-preview" style={{ background: tk["--bg"], borderColor: tk["--border"] }}>
          <span className="settings-theme-side" style={{ background: tk["--panel"] }} />
          <span className="settings-theme-lines">
            <span style={{ background: tk["--text"] }} />
            <span style={{ background: tk["--text-dim"] }} />
            <span style={{ background: prefs.accent ?? tk["--accent"] }} />
          </span>
        </span>
        <span className="settings-theme-name">{t(theme.name)}</span>
      </button>
    );
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal settings-modal" onClick={(e) => e.stopPropagation()}>
        <h2>{t("Preferences")}</h2>

        <div className="settings-section">
          <div className="settings-label">{t("Appearance")}</div>
          <div className="notes-segmented">
            {MODES.map((m) => (
              <button
                key={m.id}
                className={prefs.mode === m.id ? "active" : ""}
                onClick={() => setPreferences({ mode: m.id })}
              >
                {t(m.label)}
              </button>
            ))}
          </div>
          {prefs.mode === "system" && (
            <div className="modal-hint">{t("Follows the system: a dark and a light theme are used as it changes.")}</div>
          )}
        </div>

        <div className="settings-section">
          <div className="settings-label">{t("Dark themes")}</div>
          <div className="settings-themes">{THEMES.filter((th) => th.base === "dark").map(themeCard)}</div>
        </div>

        <div className="settings-section">
          <div className="settings-label">{t("Light themes")}</div>
          <div className="settings-themes">{THEMES.filter((th) => th.base === "light").map(themeCard)}</div>
        </div>

        <div className="settings-section">
          <div className="settings-label">{t("Accent color")}</div>
          <div className="ws-palette">
            <button
              type="button"
              className={`ws-color-chip none ${prefs.accent === null ? "active" : ""}`}
              onClick={() => setPreferences({ accent: null })}
              title={t("Theme default")}
            >
              ×
            </button>
            {ACCENTS.map((c) => (
              <button
                key={c}
                type="button"
                className={`ws-color-chip ${prefs.accent === c ? "active" : ""}`}
                style={{ background: c }}
                onClick={() => setPreferences({ accent: c })}
                title={c}
              />
            ))}
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">{t("Language")}</div>
          <div className="notes-segmented">
            {LANGUAGES.map((l) => (
              <button
                key={l.id}
                className={prefs.language === l.id ? "active" : ""}
                onClick={() => setPreferences({ language: l.id })}
              >
                {l.id === "system" ? t(l.label) : l.label}
              </button>
            ))}
          </div>
        </div>

        <div className="settings-section">
          <div className="settings-label">{t("Content width")}</div>
          <div className="notes-segmented">
            {(["narrow", "wide"] as const).map((w) => (
              <button
                key={w}
                className={prefs.contentWidth === w ? "active" : ""}
                onClick={() => setPreferences({ contentWidth: w })}
              >
                {t(w === "narrow" ? "Narrow" : "Wide")}
              </button>
            ))}
          </div>
        </div>

        <div className="row right">
          <button className="primary" onClick={onClose}>
            {t("Done")}
          </button>
        </div>
      </div>
    </div>
  );
}
