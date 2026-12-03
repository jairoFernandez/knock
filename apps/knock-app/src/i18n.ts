// UI translations. The English text is the key: `t("New note")` returns it as
// is in English and looks it up in the Spanish catalog otherwise, so a missing
// entry falls back to English instead of showing a key.
//
// `t` reads the current language on every call; App subscribes to the
// preferences, so changing the language re-renders the whole tree.

import { getPreferences, usePreferences, type LanguagePref } from "./preferences";
import { ES } from "./locales/es";

export type Language = "en" | "es";

export const LANGUAGES: { id: LanguagePref; label: string }[] = [
  { id: "system", label: "System" },
  { id: "en", label: "English" },
  { id: "es", label: "Español" },
];

const CATALOGS: Record<Exclude<Language, "en">, Record<string, string>> = { es: ES };

export function resolveLanguage(pref: LanguagePref = getPreferences().language): Language {
  if (pref !== "system") return pref;
  const nav = typeof navigator !== "undefined" ? navigator.language : "";
  return /^es\b/i.test(nav) ? "es" : "en";
}

export function currentLanguage(): Language {
  return resolveLanguage();
}

type Vars = Record<string, string | number>;

function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

/** `text` in the current language, with `{name}` placeholders filled from `vars`. */
export function t(text: string, vars?: Vars): string {
  const lang = currentLanguage();
  const translated = lang === "en" ? text : CATALOGS[lang][text] ?? text;
  return fill(translated, vars);
}

/** Picks the singular or plural form by `count`; `{count}` is filled in. */
export function tn(count: number, singular: string, plural: string, vars?: Vars): string {
  return t(count === 1 ? singular : plural, { count, ...vars });
}

/** Subscribes the component to language changes and returns the language. */
export function useLanguage(): Language {
  return resolveLanguage(usePreferences().language);
}
