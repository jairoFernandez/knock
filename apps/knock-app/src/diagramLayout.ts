// Layered graph layout and small SVG helpers shared by every diagram type.
// No DOM and no libraries: text is measured with a width table, so the output
// is the same in the app, in the exports and in node (unit tests).

export interface Pt {
  x: number;
  y: number;
}

export type Dir = "TB" | "BT" | "LR" | "RL";
export type Clip = "rect" | "ellipse" | "diamond";

export function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** Round to 1 decimal, so the SVG stays small and stable. */
export const n1 = (v: number): string => String(Math.round(v * 10) / 10);

const NARROW = "iljtfr.,:;|!'` ()[]{}/\\-";
const WIDE = "mwMW@%";

/** Approximate width of `s` in px at `size` px (proportional UI font). */
export function textWidth(s: string, size = 13): number {
  let em = 0;
  for (const ch of s) {
    const c = ch.codePointAt(0) ?? 0;
    if (c > 0x2e7f) em += 1;
    else if (NARROW.includes(ch)) em += 0.34;
    else if (WIDE.includes(ch)) em += 0.9;
    else if (ch >= "A" && ch <= "Z") em += 0.68;
    else em += 0.56;
  }
  return em * size;
}

export const LINE_H = 18;

/** `<br>` and `\n` break lines. */
export function splitLines(s: string): string[] {
  return s.replace(/<br\s*\/?>/gi, "\n").replace(/\\n/g, "\n").split("\n");
}

/** Centered text lines around (cx, cy). */
export function textBlock(lines: string[], cx: number, cy: number, cls = "dg-text", extra = ""): string {
  const top = cy - ((lines.length - 1) * LINE_H) / 2;
  return lines
    .map(
      (l, i) =>
        `<text class="${cls}" x="${n1(cx)}" y="${n1(top + i * LINE_H)}" text-anchor="middle" dominant-baseline="central"${extra}>${esc(l)}</text>`,
    )
    .join("");
}

/** CSS values allowed in `style` / `classDef` lines of a diagram. */
export function safeCss(props: string): string {
  const out: string[] = [];
  for (const part of props.split(/[;,](?![^(]*\))/)) {
    const m = /^\s*(fill|stroke|color|stroke-width|stroke-dasharray)\s*:\s*([#\w(),.% -]+?)\s*$/.exec(part);
    if (!m) continue;
    const prop = m[1] === "color" ? "fill" : m[1];
    out.push(`${prop}:${m[2]}`);
    if (m[1] === "color") out.push(`--dg-text:${m[2]}`);
  }
  return out.join(";");
}

// ---------------------------------------------------------------- layout

export interface LayoutNode {
  id: string;
  w: number;
  h: number;
  clip: Clip;
}

export interface LayoutEdge {
  from: string;
  to: string;
  /** Width of the label, 0 when there is none. */
  labelW?: number;
}

export interface PlacedNode extends LayoutNode {
  x: number;
  y: number;
}

export interface PlacedEdge {
  from: string;
  to: string;
  d: string;
  /** Where the edge touches `from` / `to`. */
  start: Pt;
  end: Pt;
  /** Unit vector in the direction of travel, into `to` (endDir) and out of `from` (startDir). */
  endDir: Pt;
  startDir: Pt;
  label: Pt;
  loop: boolean;
}

export interface Layout {
  nodes: Map<string, PlacedNode>;
  edges: PlacedEdge[];
  width: number;
  height: number;
}

interface V {
  id: string;
  cs: number; // size across the layer
  ms: number; // size along the ranks
  rank: number;
  c: number;
  m: number;
  real: boolean;
}

const MARGIN = 16;

export function layoutGraph(nodes: LayoutNode[], edges: LayoutEdge[], dir: Dir = "TB"): Layout {
  const horizontal = dir === "LR" || dir === "RL";
  const index = new Map<string, number>();
  nodes.forEach((n, i) => index.set(n.id, i));

  const verts: V[] = nodes.map((n) => ({
    id: n.id,
    cs: horizontal ? n.h : n.w,
    ms: horizontal ? n.w : n.h,
    rank: 0,
    c: 0,
    m: 0,
    real: true,
  }));

  // Edges between known nodes; self loops are drawn on their own.
  interface E {
    a: number;
    b: number;
    orig: LayoutEdge;
    reversed: boolean;
    chain: number[];
  }
  const es: E[] = [];
  const loops: LayoutEdge[] = [];
  for (const e of edges) {
    const a = index.get(e.from);
    const b = index.get(e.to);
    if (a === undefined || b === undefined) continue;
    if (a === b) loops.push(e);
    else es.push({ a, b, orig: e, reversed: false, chain: [] });
  }

  // Break cycles: an edge back to a node still on the DFS stack is reversed.
  const out: number[][] = verts.map(() => []);
  es.forEach((e, i) => out[e.a].push(i));
  const color = new Array<number>(verts.length).fill(0);
  const visit = (u: number) => {
    color[u] = 1;
    for (const ei of out[u]) {
      const e = es[ei];
      if (color[e.b] === 1) e.reversed = true;
      else if (color[e.b] === 0) visit(e.b);
    }
    color[u] = 2;
  };
  for (let i = 0; i < verts.length; i++) if (color[i] === 0) visit(i);

  // Longest-path ranks on the now acyclic graph.
  const dag = es.map((e) => (e.reversed ? { s: e.b, t: e.a } : { s: e.a, t: e.b }));
  const indeg = new Array<number>(verts.length).fill(0);
  const succ: number[][] = verts.map(() => []);
  dag.forEach(({ s, t }) => {
    indeg[t]++;
    succ[s].push(t);
  });
  const queue: number[] = [];
  indeg.forEach((d, i) => d === 0 && queue.push(i));
  for (let q = 0; q < queue.length; q++) {
    const u = queue[q];
    for (const t of succ[u]) {
      verts[t].rank = Math.max(verts[t].rank, verts[u].rank + 1);
      if (--indeg[t] === 0) queue.push(t);
    }
  }

  // Long edges get one dummy vertex per rank they cross.
  dag.forEach(({ s, t }, i) => {
    const chain = [s];
    for (let r = verts[s].rank + 1; r < verts[t].rank; r++) {
      verts.push({ id: `~${i}.${r}`, cs: 10, ms: 0, rank: r, c: 0, m: 0, real: false });
      chain.push(verts.length - 1);
    }
    chain.push(t);
    es[i].chain = chain;
  });

  const maxRank = verts.reduce((m, v) => Math.max(m, v.rank), 0);
  const layers: number[][] = Array.from({ length: maxRank + 1 }, () => []);
  verts.forEach((v, i) => layers[v.rank].push(i));

  const up: number[][] = verts.map(() => []);
  const down: number[][] = verts.map(() => []);
  es.forEach((e) => {
    for (let k = 0; k + 1 < e.chain.length; k++) {
      down[e.chain[k]].push(e.chain[k + 1]);
      up[e.chain[k + 1]].push(e.chain[k]);
    }
  });

  // Order inside the layers: barycenter sweeps.
  const pos = new Array<number>(verts.length).fill(0);
  const reindex = () => layers.forEach((l) => l.forEach((v, i) => (pos[v] = i)));
  reindex();
  const sweep = (l: number, nb: number[][]) => {
    const key = new Map<number, number>();
    layers[l].forEach((v) => {
      const ns = nb[v];
      key.set(v, ns.length ? ns.reduce((s, x) => s + pos[x], 0) / ns.length : pos[v]);
    });
    layers[l].sort((a, b) => key.get(a)! - key.get(b)! || pos[a] - pos[b]);
    layers[l].forEach((v, i) => (pos[v] = i));
  };
  for (let it = 0; it < 8; it++) {
    for (let l = 1; l <= maxRank; l++) sweep(l, up);
    for (let l = maxRank - 1; l >= 0; l--) sweep(l, down);
  }

  // Positions across the layers.
  const GAP = 28;
  layers.forEach((layer) => {
    let at = 0;
    layer.forEach((v) => {
      verts[v].c = at + verts[v].cs / 2;
      at += verts[v].cs + GAP;
    });
    const shift = (at - GAP) / 2;
    layer.forEach((v) => (verts[v].c -= shift));
  });
  const pull = (l: number, nb: number[][]) => {
    const layer = layers[l];
    const want = layer.map((v) => {
      const ns = nb[v];
      return ns.length ? ns.reduce((s, x) => s + verts[x].c, 0) / ns.length : verts[v].c;
    });
    const placed = want.slice();
    for (let i = 1; i < layer.length; i++) {
      const min = placed[i - 1] + (verts[layer[i - 1]].cs + verts[layer[i]].cs) / 2 + GAP;
      if (placed[i] < min) placed[i] = min;
    }
    const drift = placed.reduce((s, p, i) => s + (p - want[i]), 0) / (layer.length || 1);
    layer.forEach((v, i) => (verts[v].c = placed[i] - drift));
    // the shift can undo the spacing at the edges: enforce it again from the left
    for (let i = 1; i < layer.length; i++) {
      const min = verts[layer[i - 1]].c + (verts[layer[i - 1]].cs + verts[layer[i]].cs) / 2 + GAP;
      if (verts[layer[i]].c < min) verts[layer[i]].c = min;
    }
  };
  for (let it = 0; it < 6; it++) {
    for (let l = 1; l <= maxRank; l++) pull(l, up);
    for (let l = maxRank - 1; l >= 0; l--) pull(l, down);
  }
  let minC = Infinity;
  let maxC = -Infinity;
  verts.forEach((v) => {
    minC = Math.min(minC, v.c - v.cs / 2);
    maxC = Math.max(maxC, v.c + v.cs / 2);
  });
  if (!isFinite(minC)) {
    minC = 0;
    maxC = 0;
  }
  verts.forEach((v) => (v.c += MARGIN - minC));

  // Positions along the ranks.
  const anyLabel = edges.some((e) => (e.labelW ?? 0) > 0);
  const rankGap = anyLabel ? 62 : 46;
  let at = MARGIN;
  layers.forEach((layer) => {
    const size = layer.reduce((s, v) => Math.max(s, verts[v].ms), 0);
    layer.forEach((v) => (verts[v].m = at + size / 2));
    at += size + (size === 0 ? rankGap / 2 : rankGap);
  });
  const mainSize = Math.max(at - rankGap + MARGIN, 2 * MARGIN);
  const crossSize = maxC - minC + 2 * MARGIN;

  const toXY = (c: number, m: number): Pt => {
    const mm = dir === "BT" || dir === "RL" ? mainSize - m : m;
    return horizontal ? { x: mm, y: c } : { x: c, y: mm };
  };

  const placed = new Map<string, PlacedNode>();
  nodes.forEach((n, i) => {
    const p = toXY(verts[i].c, verts[i].m);
    placed.set(n.id, { ...n, x: p.x, y: p.y });
  });

  // Edge ports: several edges leaving or entering a side are spread along it.
  const portOf = new Map<string, number>();
  const spread = (list: { key: string; other: number }[], width: number) => {
    list.sort((a, b) => a.other - b.other);
    const step = Math.min(18, width / (list.length + 1));
    list.forEach((p, i) => portOf.set(p.key, (i - (list.length - 1) / 2) * step));
  };
  const outs = new Map<number, { key: string; other: number }[]>();
  const ins = new Map<number, { key: string; other: number }[]>();
  es.forEach((e, i) => {
    const top = e.reversed ? e.b : e.a; // upper in rank order
    const bottom = e.reversed ? e.a : e.b;
    const first = e.chain[1];
    const last = e.chain[e.chain.length - 2];
    (outs.get(top) ?? outs.set(top, []).get(top)!).push({ key: `o${i}`, other: verts[first].c });
    (ins.get(bottom) ?? ins.set(bottom, []).get(bottom)!).push({ key: `i${i}`, other: verts[last].c });
  });
  outs.forEach((l, v) => spread(l, verts[v].cs));
  ins.forEach((l, v) => spread(l, verts[v].cs));

  const placedEdges: PlacedEdge[] = [];
  const clipOf = (v: number) => nodes[v]?.clip ?? "rect";
  es.forEach((e, i) => {
    const top = e.chain[0];
    const bottom = e.chain[e.chain.length - 1];
    const offOut = clipOf(top) === "rect" ? (portOf.get(`o${i}`) ?? 0) : 0;
    const offIn = clipOf(bottom) === "rect" ? (portOf.get(`i${i}`) ?? 0) : 0;
    const pts: Pt[] = [];
    e.chain.forEach((v, k) => {
      if (k === 0) pts.push(toXY(verts[v].c + offOut, verts[v].m + verts[v].ms / 2));
      else if (k === e.chain.length - 1) pts.push(toXY(verts[v].c + offIn, verts[v].m - verts[v].ms / 2));
      else pts.push(toXY(verts[v].c, verts[v].m));
    });
    if (e.reversed) pts.reverse();
    placedEdges.push(finishEdge(e.orig, pts, horizontal, e.chain.length > 2 ? e.chain.length >> 1 : -1, e.reversed));
  });
  loops.forEach((e) => {
    const n = placed.get(e.from)!;
    const s = { x: n.x + n.w / 2, y: n.y - Math.min(8, n.h / 4) };
    const t = { x: n.x + n.w / 2, y: n.y + Math.min(8, n.h / 4) };
    placedEdges.push({
      from: e.from,
      to: e.to,
      d: `M${n1(s.x)},${n1(s.y)} C${n1(s.x + 46)},${n1(s.y - 22)} ${n1(t.x + 46)},${n1(t.y + 22)} ${n1(t.x)},${n1(t.y)}`,
      start: s,
      end: t,
      startDir: { x: 1, y: 0 },
      endDir: { x: -1, y: 0 },
      label: { x: s.x + 48, y: n.y },
      loop: true,
    });
  });

  let width = horizontal ? mainSize : crossSize;
  const height = horizontal ? crossSize : mainSize;
  // Loops and labels can stick out on the right.
  placedEdges.forEach((e) => {
    if (e.loop) width = Math.max(width, e.label.x + 40);
  });
  return { nodes: placed, edges: placedEdges, width, height };
}

function finishEdge(orig: LayoutEdge, pts: Pt[], horizontal: boolean, mid: number, reversed: boolean): PlacedEdge {
  let d = `M${n1(pts[0].x)},${n1(pts[0].y)}`;
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    if (horizontal) {
      const mx = (a.x + b.x) / 2;
      d += ` C${n1(mx)},${n1(a.y)} ${n1(mx)},${n1(b.y)} ${n1(b.x)},${n1(b.y)}`;
    } else {
      const my = (a.y + b.y) / 2;
      d += ` C${n1(a.x)},${n1(my)} ${n1(b.x)},${n1(my)} ${n1(b.x)},${n1(b.y)}`;
    }
  }
  const first = pts[0];
  const second = pts[1];
  const last = pts[pts.length - 1];
  const prev = pts[pts.length - 2];
  const along = (a: Pt, b: Pt): Pt => {
    const v = horizontal ? { x: Math.sign(b.x - a.x), y: 0 } : { x: 0, y: Math.sign(b.y - a.y) };
    return v.x === 0 && v.y === 0 ? unit(b.x - a.x, b.y - a.y) : v;
  };
  let label: Pt;
  if (mid > 0) {
    // chain is in rank order; reversed lists were flipped, so the middle stays the middle
    const k = reversed ? pts.length - 1 - mid : mid;
    label = pts[Math.min(Math.max(k, 0), pts.length - 1)];
  } else {
    label = { x: (first.x + last.x) / 2, y: (first.y + last.y) / 2 };
  }
  return {
    from: orig.from,
    to: orig.to,
    d,
    start: first,
    end: last,
    startDir: along(first, second),
    endDir: along(prev, last),
    label,
    loop: false,
  };
}

function unit(dx: number, dy: number): Pt {
  const len = Math.hypot(dx, dy) || 1;
  return { x: dx / len, y: dy / len };
}

// ---------------------------------------------------------------- marks

/** Arrow head with its tip at `p`, travelling along `d` (a unit vector). */
export function arrowHead(p: Pt, d: Pt, kind: "arrow" | "open" | "hollow" | "cross" | "circle" | "diamond" | "diamond-fill"): string {
  const nx = -d.y;
  const ny = d.x;
  const at = (back: number, side: number): string =>
    `${n1(p.x - d.x * back + nx * side)},${n1(p.y - d.y * back + ny * side)}`;
  switch (kind) {
    case "arrow":
      return `<polygon class="dg-head" points="${at(0, 0)} ${at(10, 4.5)} ${at(10, -4.5)}"/>`;
    case "hollow":
      return `<polygon class="dg-head hollow" points="${at(0, 0)} ${at(12, 6)} ${at(12, -6)}"/>`;
    case "open":
      return `<polyline class="dg-edge" points="${at(10, 5)} ${at(0, 0)} ${at(10, -5)}"/>`;
    case "diamond":
    case "diamond-fill":
      return `<polygon class="dg-head${kind === "diamond" ? " hollow" : ""}" points="${at(0, 0)} ${at(8, 5)} ${at(16, 0)} ${at(8, -5)}"/>`;
    case "cross":
      return (
        `<path class="dg-edge" d="M${at(11, 5)} L${at(1, -5)} M${at(11, -5)} L${at(1, 5)}"/>`
      );
    case "circle":
      return `<circle class="dg-head hollow" cx="${n1(p.x - d.x * 5)}" cy="${n1(p.y - d.y * 5)}" r="4.5"/>`;
  }
}

export function svgWrap(width: number, height: number, body: string, label: string): string {
  const w = Math.ceil(width);
  const h = Math.ceil(height);
  return (
    `<svg class="dg" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" ` +
    `role="img" aria-label="${esc(label)}">${body}</svg>`
  );
}

/** Edge label with a background so the line does not run through the text. */
export function edgeLabel(text: string, at: Pt): string {
  const lines = splitLines(text);
  const w = Math.max(...lines.map((l) => textWidth(l, 12))) + 10;
  const h = lines.length * 16 + 4;
  return (
    `<rect class="dg-label-bg" x="${n1(at.x - w / 2)}" y="${n1(at.y - h / 2)}" width="${n1(w)}" height="${n1(h)}" rx="3"/>` +
    lines
      .map(
        (l, i) =>
          `<text class="dg-text dg-small" x="${n1(at.x)}" y="${n1(at.y - ((lines.length - 1) * 8) + i * 16)}" text-anchor="middle" dominant-baseline="central">${esc(l)}</text>`,
      )
      .join("")
  );
}

export function labelSize(text: string): number {
  return Math.max(...splitLines(text).map((l) => textWidth(l, 12))) + 10;
}
