import { useEffect, useRef } from "react";
import { t } from "./i18n";
import { IS_MAC } from "./NoteToolbar";
import { canStep, noteOf, type NoteTabs } from "./notesTabs";

interface Props {
  tabs: NoteTabs;
  /** Back (-1) or forward (1) in the tab on screen. */
  onStep: (delta: -1 | 1) => void;
  onActivate: (id: number) => void;
  onClose: (id: number) => void;
  onNew: () => void;
}

const arrow = (d: string) => (
  <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d={d} />
  </svg>
);

export function NoteTabsBar({ tabs, onStep, onActivate, onClose, onNew }: Props) {
  const activeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Braces matter: Chromium's scrollIntoView returns a Promise, which React would take as a cleanup.
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [tabs]);

  return (
    <div className="notes-tabs">
      <button
        className="notes-icon-btn notes-nav-btn"
        disabled={!canStep(tabs, -1)}
        onClick={() => onStep(-1)}
        title={`${t("Previous note")} (${IS_MAC ? "⌘[" : "Alt+←"})`}
        aria-label={t("Previous note")}
      >
        {arrow("M10 3L5 8l5 5")}
      </button>
      <button
        className="notes-icon-btn notes-nav-btn"
        disabled={!canStep(tabs, 1)}
        onClick={() => onStep(1)}
        title={`${t("Next note")} (${IS_MAC ? "⌘]" : "Alt+→"})`}
        aria-label={t("Next note")}
      >
        {arrow("M6 3l5 5-5 5")}
      </button>
      <div className="notes-tab-strip" role="tablist">
        {tabs.tabs.map((tab) => {
          const note = noteOf(tab);
          const active = tab.id === tabs.active;
          const name = note?.name ?? t("New tab");
          return (
            <div
              key={tab.id}
              ref={active ? activeRef : undefined}
              className={`notes-tab${active ? " active" : ""}`}
              onMouseUp={(e) => {
                if (e.button === 1) onClose(tab.id);
              }}
            >
              <button role="tab" aria-selected={active} className="notes-tab-label" onClick={() => onActivate(tab.id)} title={name}>
                {name}
              </button>
              <button
                className="notes-tab-close"
                onClick={() => onClose(tab.id)}
                title={active ? `${t("Close tab")} (${IS_MAC ? "⌘W" : "Ctrl+W"})` : t("Close tab")}
                aria-label={t("Close tab")}
              >
                ×
              </button>
            </div>
          );
        })}
      </div>
      <button
        className="notes-icon-btn notes-nav-btn"
        onClick={onNew}
        title={`${t("New tab")} (${IS_MAC ? "⌘T" : "Ctrl+T"})`}
        aria-label={t("New tab")}
      >
        +
      </button>
    </div>
  );
}
