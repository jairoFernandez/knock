// Sequence diagrams (Mermaid syntax, and the PlantUML subset people use) and
// pie charts, drawn as SVG.

import { arrowHead, esc, n1, splitLines, svgWrap, textBlock, textWidth, type Pt } from "./diagramLayout.js";

export class DiagramError extends Error {}

// ---------------------------------------------------------------- sequence

interface Part {
  id: string;
  label: string;
  actor: boolean;
}

type Head = "arrow" | "open" | "none" | "cross";

type Ev =
  | { t: "msg"; from: string; to: string; text: string; dashed: boolean; head: Head; both: boolean; on: boolean; off: boolean }
  | { t: "note"; side: "over" | "left" | "right"; a: string; b?: string; text: string }
  | { t: "open"; kind: string; text: string }
  | { t: "else"; text: string }
  | { t: "close" }
  | { t: "act"; id: string; on: boolean };

const MSG_OPS = String.raw`<<-->>|<<->>|-->>|->>|--x|-x|--\)|-\)|-->|->|<--|<-`;
const MSG = new RegExp(
  String.raw`^("[^"]+"|[^\s<>:+]+?)\s*(${MSG_OPS})\s*([+-])?\s*("[^"]+"|[^\s:]+)\s*(?::\s*(.*))?$`,
);
const NOTE = /^note\s+(left of|right of|over)\s+([^:,]+?)(?:\s*,\s*([^:]+?))?\s*(?::\s*(.*))?$/i;
const BLOCKS = ["loop", "alt", "opt", "par", "critical", "break", "rect", "group", "box"];

function unquote(s: string): string {
  return s.length > 1 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

function parseSequence(src: string, plantuml: boolean): { parts: Part[]; events: Ev[]; numbered: boolean; title: string } {
  const parts = new Map<string, Part>();
  const events: Ev[] = [];
  let numbered = false;
  let title = "";
  const ensure = (raw: string, label?: string, actor = false): string => {
    const id = unquote(raw);
    const known = parts.get(id);
    if (!known) parts.set(id, { id, label: label ?? id, actor });
    else if (label !== undefined) {
      known.label = label;
      known.actor = known.actor || actor;
    }
    return id;
  };
  const lines = src.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/^\s*%%.*$|^\s*'.*$/, "").trim();
    if (!line || /^(sequenceDiagram|@startuml|@enduml|hide |skinparam|!|\|\|\||\.\.\.|\{)/i.test(line)) continue;
    if (/^autonumber\b/i.test(line)) {
      numbered = true;
      continue;
    }
    const t = /^title\s*:?\s*(.+)$/i.exec(line);
    if (t) {
      title = t[1];
      continue;
    }
    const decl = /^(participant|actor|boundary|control|entity|database|collections|queue)\s+(.+)$/i.exec(line);
    if (decl) {
      const actor = decl[1].toLowerCase() === "actor";
      const rest = decl[2].trim();
      const as = /^(.+?)\s+as\s+(.+)$/i.exec(rest);
      if (!as) ensure(rest, undefined, actor);
      else if (plantuml && (as[1].startsWith('"') || !as[2].startsWith('"') && /\s/.test(as[1]))) {
        // participant "Long name" as L
        ensure(as[2], unquote(as[1]).trim(), actor);
      } else if (plantuml && as[2].startsWith('"')) {
        ensure(as[1], unquote(as[2]), actor);
      } else {
        ensure(as[1], unquote(as[2]).trim(), actor);
      }
      continue;
    }
    if (/^==.*==$/.test(line)) continue;
    let nm = NOTE.exec(line);
    if (nm && nm[4] === undefined && plantuml) {
      // multi-line PlantUML note up to `end note`
      const body: string[] = [];
      while (++i < lines.length && !/^end\s*note$/i.test(lines[i].trim())) body.push(lines[i].trim());
      nm = [nm[0], nm[1], nm[2], nm[3], body.join("\n")] as unknown as RegExpExecArray;
    }
    if (nm) {
      const side = nm[1].toLowerCase().startsWith("left") ? "left" : nm[1].toLowerCase().startsWith("right") ? "right" : "over";
      const a = ensure(nm[2].trim());
      const b = nm[3] ? ensure(nm[3].trim()) : undefined;
      events.push({ t: "note", side, a, b, text: (nm[4] ?? "").trim() });
      continue;
    }
    const act = /^(activate|deactivate)\s+(.+)$/i.exec(line);
    if (act) {
      events.push({ t: "act", id: ensure(act[2].trim()), on: act[1].toLowerCase() === "activate" });
      continue;
    }
    const kw = /^(\w+)\b\s*(.*)$/.exec(line);
    if (kw) {
      const w = kw[1].toLowerCase();
      if (BLOCKS.includes(w) && !MSG.test(line)) {
        events.push({ t: "open", kind: w, text: kw[2] });
        continue;
      }
      if ((w === "else" || w === "and" || w === "option") && !MSG.test(line)) {
        events.push({ t: "else", text: kw[2] });
        continue;
      }
      if (w === "end" && !MSG.test(line)) {
        events.push({ t: "close" });
        continue;
      }
    }
    const m = MSG.exec(line);
    if (!m) continue;
    let op = m[2];
    let from = unquote(m[1]);
    let to = unquote(m[4]);
    if (op === "<-" || op === "<--") {
      [from, to] = [to, from];
      op = op === "<-" ? "->" : "-->";
    }
    ensure(from);
    ensure(to);
    const both = op.startsWith("<<");
    let head: Head = "arrow";
    if (op.endsWith("x")) head = "cross";
    else if (op.endsWith(")")) head = "open";
    else if (op === "->" || op === "-->") head = plantuml ? "arrow" : "none";
    else head = "arrow";
    events.push({
      t: "msg",
      from,
      to,
      text: (m[5] ?? "").trim(),
      dashed: /^(<<)?--/.test(op),
      head,
      both,
      on: m[3] === "+",
      off: m[3] === "-",
    });
  }
  return { parts: [...parts.values()], events, numbered, title };
}

const BOX_H = 34;
const M = 16;

export function renderSequence(src: string, plantuml = false): string {
  const { parts, events, numbered, title } = parseSequence(src, plantuml);
  if (!parts.length) throw new DiagramError("no participants or messages");
  const idx = new Map(parts.map((p, i) => [p.id, i]));
  const boxW = parts.map((p) => Math.max(...splitLines(p.label).map((l) => textWidth(l))) + 28);
  boxW.forEach((w, i) => (boxW[i] = Math.max(w, 90)));

  // Space between neighbours: boxes, then what the messages and notes need.
  const gap = parts.slice(1).map((_, i) => (boxW[i] + boxW[i + 1]) / 2 + 22);
  const need = (a: number, b: number, w: number) => {
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (lo === hi) return;
    let have = 0;
    for (let k = lo; k < hi; k++) have += gap[k];
    if (have < w) for (let k = lo; k < hi; k++) gap[k] += (w - have) / (hi - lo);
  };
  for (const e of events) {
    if (e.t === "msg") {
      const a = idx.get(e.from)!;
      const b = idx.get(e.to)!;
      const w = Math.max(...splitLines(e.text).map((l) => textWidth(l, 12))) + 36;
      if (a !== b) need(a, b, w);
      else if (a + 1 < parts.length) need(a, a + 1, w + 30 + boxW[a] / 2);
    } else if (e.t === "note") {
      const a = idx.get(e.a)!;
      const w = Math.max(...splitLines(e.text).map((l) => textWidth(l, 12))) + 24;
      if (e.side === "over" && e.b !== undefined) need(a, idx.get(e.b)!, w);
      else if (e.side === "right" && a + 1 < parts.length) need(a, a + 1, w + 24);
      else if (e.side === "left" && a > 0) need(a - 1, a, w + 24);
    }
  }
  const cx: number[] = [M + boxW[0] / 2];
  gap.forEach((g, i) => cx.push(cx[i] + g));
  const leftEdge = (i: number) => cx[i] - boxW[i] / 2;
  let rightmost = cx[cx.length - 1] + boxW[boxW.length - 1] / 2;

  const blocksSvg: string[] = [];
  const bodySvg: string[] = [];
  const actBars: string[] = [];
  let y = M + (title ? 26 : 0) + BOX_H + 34;
  const top = y - 34;
  const open = new Map<string, number[]>();
  const stack: { kind: string; text: string; y0: number; minX: number; maxX: number; elses: { y: number; text: string }[] }[] = [];
  let n = 0;

  const touch = (x0: number, x1: number) => {
    for (const b of stack) {
      b.minX = Math.min(b.minX, x0);
      b.maxX = Math.max(b.maxX, x1);
    }
  };
  const barStart = (id: string) => {
    const s = open.get(id) ?? [];
    s.push(y);
    open.set(id, s);
  };
  const barEnd = (id: string, yEnd: number) => {
    const s = open.get(id);
    const y0 = s?.pop();
    if (y0 === undefined) return;
    const depth = s!.length;
    const x = cx[idx.get(id)!] + depth * 4 - 4;
    actBars.push(`<rect class="dg-node" x="${n1(x)}" y="${n1(y0)}" width="8" height="${n1(Math.max(yEnd - y0, 6))}" rx="1.5"/>`);
  };

  for (const e of events) {
    if (e.t === "msg") {
      const a = idx.get(e.from)!;
      const b = idx.get(e.to)!;
      const lines = splitLines((numbered ? `${++n}. ` : "") + e.text);
      const h = lines.length * 15;
      const ly = y + 6 + h / 2;
      if (a === b) {
        const ay = y + 8 + h;
        const x0 = cx[a] + 4;
        bodySvg.push(
          `<path class="dg-edge${e.dashed ? " dotted" : ""}" d="M${n1(x0)},${n1(ay)} h30 v18 h-30"/>` +
            arrowHead({ x: x0, y: ay + 18 }, { x: -1, y: 0 }, e.head === "none" ? "open" : e.head === "arrow" ? "arrow" : e.head),
        );
        lines.forEach((l, k) =>
          bodySvg.push(`<text class="dg-text dg-small" x="${n1(cx[a] + 40)}" y="${n1(y + 6 + k * 15 + 7)}" dominant-baseline="central">${esc(l)}</text>`),
        );
        touch(cx[a] - 10, cx[a] + 40 + Math.max(...lines.map((l) => textWidth(l, 12))));
        rightmost = Math.max(rightmost, cx[a] + 48 + Math.max(...lines.map((l) => textWidth(l, 12))));
        if (e.on) {
          y += 0;
          barStart(e.to);
        }
        if (e.off) barEnd(e.from, ay);
        y = ay + 18 + 14;
        continue;
      }
      const ay = y + 12 + h;
      const dir: Pt = { x: Math.sign(cx[b] - cx[a]), y: 0 };
      const x0 = cx[a] + dir.x * (open.get(e.from)?.length ? 4 : 0);
      const x1 = cx[b] - dir.x * (open.get(e.to)?.length || e.on ? 4 : 0);
      bodySvg.push(`<path class="dg-edge${e.dashed ? " dotted" : ""}" d="M${n1(x0)},${n1(ay)} L${n1(x1)},${n1(ay)}"/>`);
      if (e.head !== "none") bodySvg.push(arrowHead({ x: x1, y: ay }, dir, e.head));
      else bodySvg.push(arrowHead({ x: x1, y: ay }, dir, "open"));
      if (e.both) bodySvg.push(arrowHead({ x: x0, y: ay }, { x: -dir.x, y: 0 }, "arrow"));
      lines.forEach((l, k) =>
        bodySvg.push(
          `<text class="dg-text dg-small" x="${n1((x0 + x1) / 2)}" y="${n1(y + 6 + k * 15 + 7)}" text-anchor="middle" dominant-baseline="central">${esc(l)}</text>`,
        ),
      );
      touch(Math.min(cx[a], cx[b]) - 10, Math.max(cx[a], cx[b]) + 10);
      if (e.on) {
        y = ay;
        barStart(e.to);
      }
      if (e.off) barEnd(e.from, ay);
      y = ay + 16;
      void ly;
    } else if (e.t === "note") {
      const a = idx.get(e.a)!;
      const lines = splitLines(e.text);
      const w = Math.max(...lines.map((l) => textWidth(l, 12))) + 20;
      const h = lines.length * 15 + 10;
      let x0: number;
      let x1: number;
      if (e.side === "over") {
        const b = e.b !== undefined ? idx.get(e.b)! : a;
        const mid = (cx[a] + cx[b]) / 2;
        const half = Math.max(w, Math.abs(cx[b] - cx[a]) + 40) / 2;
        x0 = mid - half;
        x1 = mid + half;
      } else if (e.side === "right") {
        x0 = cx[a] + 12;
        x1 = x0 + w;
      } else {
        x1 = cx[a] - 12;
        x0 = x1 - w;
      }
      if (x0 < 4) {
        x1 += 4 - x0;
        x0 = 4;
      }
      rightmost = Math.max(rightmost, x1 + M);
      touch(x0, x1);
      bodySvg.push(
        `<rect class="dg-note" x="${n1(x0)}" y="${n1(y)}" width="${n1(x1 - x0)}" height="${n1(h)}" rx="3"/>` +
          lines
            .map(
              (l, k) =>
                `<text class="dg-text dg-small" x="${n1((x0 + x1) / 2)}" y="${n1(y + 5 + 7.5 + k * 15)}" text-anchor="middle" dominant-baseline="central">${esc(l)}</text>`,
            )
            .join(""),
      );
      y += h + 12;
    } else if (e.t === "open") {
      stack.push({ kind: e.kind, text: e.text, y0: y, minX: Infinity, maxX: -Infinity, elses: [] });
      y += 26;
    } else if (e.t === "else") {
      const b = stack[stack.length - 1];
      if (b) {
        b.elses.push({ y, text: e.text });
        y += 22;
      }
    } else if (e.t === "close") {
      const b = stack.pop();
      if (!b) continue;
      const x0 = (isFinite(b.minX) ? b.minX : leftEdge(0)) - 14;
      const x1 = (isFinite(b.maxX) ? b.maxX : rightmost - M) + 14;
      y += 6;
      const tag = b.kind === "rect" || b.kind === "box" ? "" : b.kind;
      const tagW = textWidth(tag, 11) + 16;
      blocksSvg.push(
        `<rect class="dg-group" x="${n1(x0)}" y="${n1(b.y0)}" width="${n1(x1 - x0)}" height="${n1(y - b.y0)}" rx="3"/>` +
          (tag
            ? `<path class="dg-node" d="M${n1(x0)},${n1(b.y0)} h${n1(tagW)} v10 l-6,6 h${n1(-tagW + 6)} z"/>` +
              `<text class="dg-text dg-small" x="${n1(x0 + 7)}" y="${n1(b.y0 + 9)}" dominant-baseline="central" font-weight="600">${esc(tag)}</text>`
            : "") +
          (b.text
            ? `<text class="dg-text dg-small" x="${n1(x0 + tagW + 8)}" y="${n1(b.y0 + 9)}" dominant-baseline="central">[${esc(b.text)}]</text>`
            : "") +
          b.elses
            .map(
              (el) =>
                `<path class="dg-edge dotted" d="M${n1(x0)},${n1(el.y)} H${n1(x1)}"/>` +
                (el.text
                  ? `<text class="dg-text dg-small" x="${n1(x0 + 8)}" y="${n1(el.y + 11)}" dominant-baseline="central">[${esc(el.text)}]</text>`
                  : ""),
            )
            .join(""),
      );
      touch(x0, x1);
      rightmost = Math.max(rightmost, x1 + M);
      y += 4;
    } else if (e.t === "act") {
      if (e.on) barStart(e.id);
      else barEnd(e.id, y);
    }
  }
  open.forEach((_, id) => {
    while (open.get(id)?.length) barEnd(id, y);
  });

  const yEnd = y + 14;
  const width = rightmost + M;
  const height = yEnd + BOX_H + M;
  const box = (i: number, by: number) => {
    const p = parts[i];
    const rx = p.actor ? BOX_H / 2 : 4;
    return (
      `<rect class="dg-node" x="${n1(leftEdge(i))}" y="${n1(by)}" width="${n1(boxW[i])}" height="${BOX_H}" rx="${rx}"/>` +
      textBlock(splitLines(p.label), cx[i], by + BOX_H / 2)
    );
  };
  const body =
    (title ? textBlock([title], width / 2, M + 8, "dg-text dg-title") : "") +
    blocksSvg.join("") +
    parts
      .map((_, i) => `<path class="dg-edge dotted dg-life" d="M${n1(cx[i])},${n1(top + BOX_H)} V${n1(yEnd)}"/>`)
      .join("") +
    actBars.join("") +
    bodySvg.join("") +
    parts.map((_, i) => box(i, top) + box(i, yEnd)).join("");
  return svgWrap(width, height, body, "Sequence diagram");
}

// ---------------------------------------------------------------- pie

const PIE_COLORS = ["#8b6cff", "#4ec9b0", "#f6b26b", "#7aa2ff", "#e36572", "#75d76b", "#e0a04a", "#c792ea", "#5fb3b3", "#d4a5a5"];

export function renderPie(src: string): string {
  let title = "";
  let showData = false;
  const rows: { label: string; value: number }[] = [];
  for (const raw of src.split("\n")) {
    const line = raw.replace(/^\s*%%.*$/, "").trim();
    if (!line) continue;
    const head = /^pie\b\s*(showData)?\s*(?:title\s+(.*))?$/i.exec(line);
    if (head) {
      showData = !!head[1];
      if (head[2]) title = head[2];
      continue;
    }
    const t = /^title\s+(.*)$/i.exec(line);
    if (t) {
      title = t[1];
      continue;
    }
    const m = /^"([^"]+)"\s*:\s*(-?\d+(?:\.\d+)?)\s*$/.exec(line) ?? /^([^:]+?)\s*:\s*(-?\d+(?:\.\d+)?)\s*$/.exec(line);
    if (m) {
      const value = Number(m[2]);
      if (value > 0) rows.push({ label: m[1].trim(), value });
    }
  }
  if (!rows.length) throw new DiagramError('no slices: write lines like "Dogs" : 42');
  const total = rows.reduce((s, r) => s + r.value, 0);
  const R = 92;
  const top = title ? 40 : 16;
  const cxp = 16 + R;
  const cyp = top + R;
  const fmt = (v: number) => String(Math.round(v * 100) / 100);
  const legend = rows.map((r) => `${r.label}${showData ? ` [${fmt(r.value)}]` : ""}`);
  const legendW = Math.max(...legend.map((l) => textWidth(l, 12))) + 28;
  const width = 2 * R + 32 + 24 + legendW + 16;
  const height = Math.max(top + 2 * R + 16, top + rows.length * 22 + 8);
  let a0 = -Math.PI / 2;
  const slices = rows
    .map((r, i) => {
      const frac = r.value / total;
      const a1 = a0 + frac * 2 * Math.PI;
      const color = PIE_COLORS[i % PIE_COLORS.length];
      let s: string;
      if (rows.length === 1) {
        s = `<circle class="dg-slice" cx="${n1(cxp)}" cy="${n1(cyp)}" r="${R}" style="fill:${color}"/>`;
      } else {
        const p = (a: number) => `${n1(cxp + R * Math.cos(a))},${n1(cyp + R * Math.sin(a))}`;
        s = `<path class="dg-slice" d="M${n1(cxp)},${n1(cyp)} L${p(a0)} A${R},${R} 0 ${frac > 0.5 ? 1 : 0} 1 ${p(a1)} Z" style="fill:${color}"/>`;
      }
      if (frac >= 0.06) {
        const am = (a0 + a1) / 2;
        s += `<text class="dg-slice-text" x="${n1(cxp + R * 0.62 * Math.cos(am))}" y="${n1(cyp + R * 0.62 * Math.sin(am))}" text-anchor="middle" dominant-baseline="central">${Math.round(frac * 100)}%</text>`;
      }
      a0 = a1;
      return s;
    })
    .join("");
  const lx = 2 * R + 32 + 24;
  const leg = legend
    .map(
      (l, i) =>
        `<rect x="${lx}" y="${top + 4 + i * 22}" width="12" height="12" rx="2" style="fill:${PIE_COLORS[i % PIE_COLORS.length]}"/>` +
        `<text class="dg-text dg-small" x="${lx + 20}" y="${top + 10 + i * 22}" dominant-baseline="central">${esc(l)}</text>`,
    )
    .join("");
  return svgWrap(
    width,
    height,
    (title ? textBlock([title], width / 2, 18, "dg-text dg-title") : "") + slices + leg,
    title || "Pie chart",
  );
}
