// Matching and ranking behind the global search and the marks on what it
// finds. Pure, so it can be tested in node.

/** Lowercase and without accents. */
export const foldText = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export const queryWords = (query: string): string[] => foldText(query).split(/\s+/).filter(Boolean);

export interface Searchable {
  title: string;
  /** Shown after the title: a path, an address. */
  detail?: string;
  /** Not shown, but found: tags, descriptions. */
  keywords?: string;
  /** Added to the score, to settle between equals. */
  boost?: number;
}

const WORD_START = /[^\p{L}\p{N}]/u;

function wordScore(word: string, title: string, rest: string): number {
  const at = title.indexOf(word);
  if (at >= 0) {
    if (title === word) return 100;
    if (at === 0) return 60;
    for (let i = at; i >= 0; i = title.indexOf(word, i + 1)) if (WORD_START.test(title[i - 1])) return 40;
    return 20;
  }
  return rest.includes(word) ? 8 : 0;
}

/** Those with every word of the query, the best first. All without a query. */
export function rankItems<T extends Searchable>(items: readonly T[], query: string, limit: number): T[] {
  const words = queryWords(query);
  if (!words.length) return items.slice(0, limit);
  const phrase = words.join(" ");
  const scored: { item: T; score: number }[] = [];
  for (const item of items) {
    const title = foldText(item.title);
    const rest = foldText(`${item.detail ?? ""} ${item.keywords ?? ""}`);
    let score = title === phrase ? 50 : words.length > 1 && title.includes(phrase) ? 25 : 0;
    const all = words.every((w) => {
      const s = wordScore(w, title, rest);
      score += s;
      return s > 0;
    });
    if (all) scored.push({ item, score: score + (item.boost ?? 0) });
  }
  // The sort is stable: equals stay in the order they came.
  return scored
    .sort((a, b) => b.score - a.score || a.item.title.length - b.item.title.length)
    .slice(0, limit)
    .map((s) => s.item);
}

/** `text` in pieces, saying which ones match a word of the query. */
export function markParts(text: string, query: string): { text: string; hit: boolean }[] {
  const words = queryWords(query);
  // A letter and the accents written apart from it go together.
  const chars = text.match(/.\p{M}*/gsu) ?? [];
  // Folding can change the length: remember the char each folded one is from.
  let folded = "";
  const from: number[] = [];
  chars.forEach((c, i) => {
    const f = foldText(c);
    folded += f;
    for (let k = 0; k < f.length; k++) from.push(i);
  });
  const hit = new Array<boolean>(chars.length).fill(false);
  for (const w of words) {
    for (let at = folded.indexOf(w); at >= 0; at = folded.indexOf(w, at + w.length)) {
      for (let k = at; k < at + w.length; k++) hit[from[k]] = true;
    }
  }
  const parts: { text: string; hit: boolean }[] = [];
  chars.forEach((c, i) => {
    const last = parts[parts.length - 1];
    if (last && last.hit === hit[i]) last.text += c;
    else parts.push({ text: c, hit: hit[i] });
  });
  return parts;
}
