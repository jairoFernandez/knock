// Knowledge graph of the notes: nodes, edges and a small force layout (no DOM,
// no Tauri): unit-tested in tests/notesGraph.test.mjs.

import type { NoteScope } from "./notesModel.js";
import type { NotesIndex } from "./noteRefs.js";

export type GraphNodeKind = "note" | "tag" | "request" | "flow";

export interface GraphNode {
  id: string;
  kind: GraphNodeKind;
  label: string;
  scope?: NoteScope;
  name?: string;
  encrypted?: boolean;
  degree: number;
}

export interface GraphEdge {
  source: string;
  target: string;
  kind: "link" | "tag" | "file";
}

export interface GraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphOptions {
  tags: boolean;
  files: boolean;
  orphans: boolean;
  /** Only the notes within `depth` hops of this one. */
  focus?: { scope: NoteScope; name: string; depth: number } | null;
}

export const noteId = (scope: NoteScope, name: string) => `note:${scope}:${name}`;

export function buildGraph(index: NotesIndex, opts: GraphOptions): GraphData {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  for (const n of index.notes) {
    nodes.set(noteId(n.scope, n.name), {
      id: noteId(n.scope, n.name),
      kind: "note",
      label: n.name,
      scope: n.scope,
      name: n.name,
      encrypted: n.encrypted,
      degree: 0,
    });
  }
  const addEdge = (source: string, target: string, kind: GraphEdge["kind"]) => {
    if (source === target) return;
    // Undirected: a link in each direction is one edge.
    const key = source < target ? `${source}\u0000${target}` : `${target}\u0000${source}`;
    if (!edges.has(key)) edges.set(key, { source, target, kind });
  };
  for (const n of index.notes) {
    const from = noteId(n.scope, n.name);
    for (const l of n.links) {
      if (l.kind === "note" && l.scope) {
        const to = noteId(l.scope, l.target);
        if (nodes.has(to)) addEdge(from, to, "link");
      } else if (opts.files && (l.kind === "request" || l.kind === "flow")) {
        const id = `${l.kind}:${l.target}`;
        if (!nodes.has(id)) {
          const label = l.target.replace(/^(requests|flows)\//, "").replace(/\.toml$/, "");
          nodes.set(id, { id, kind: l.kind, label, degree: 0 });
        }
        addEdge(from, id, "file");
      }
    }
    if (opts.tags && !n.encrypted) {
      for (const tag of n.tags) {
        const key = tag.toLowerCase();
        const id = `tag:${key}`;
        if (!nodes.has(id)) nodes.set(id, { id, kind: "tag", label: `#${tag}`, degree: 0 });
        addEdge(from, id, "tag");
      }
    }
  }
  let edgeList = [...edges.values()];
  let keep: Set<string> | null = null;
  if (opts.focus) {
    const start = noteId(opts.focus.scope, opts.focus.name);
    keep = new Set([start]);
    let frontier = [start];
    for (let d = 0; d < opts.focus.depth && frontier.length; d++) {
      const next: string[] = [];
      for (const e of edgeList) {
        for (const [a, b] of [[e.source, e.target], [e.target, e.source]]) {
          // Tags and files are leaves: walking through them links every note
          // that shares a tag, which buries the neighbourhood.
          if (frontier.includes(a) && !keep.has(b)) {
            keep.add(b);
            if (nodes.get(b)?.kind === "note") next.push(b);
          }
        }
      }
      frontier = next;
    }
    edgeList = edgeList.filter((e) => keep!.has(e.source) && keep!.has(e.target));
  }
  for (const e of edgeList) {
    nodes.get(e.source)!.degree++;
    nodes.get(e.target)!.degree++;
  }
  const nodeList = [...nodes.values()].filter(
    (n) => (keep ? keep.has(n.id) : true) && (n.degree > 0 || (n.kind === "note" && (opts.orphans || keep !== null))),
  );
  return { nodes: nodeList, edges: edgeList };
}

export interface Point {
  x: number;
  y: number;
  vx: number;
  vy: number;
  /** Pinned while dragged. */
  fixed?: boolean;
}

/** Starting positions on a spiral, keeping those already laid out. */
export function seedPositions(nodes: readonly GraphNode[], prev: ReadonlyMap<string, Point>): Map<string, Point> {
  const out = new Map<string, Point>();
  nodes.forEach((n, i) => {
    const p = prev.get(n.id);
    if (p) {
      out.set(n.id, { ...p, fixed: false });
      return;
    }
    const angle = i * 2.399963; // golden angle
    const r = 12 * Math.sqrt(i + 1);
    out.set(n.id, { x: r * Math.cos(angle), y: r * Math.sin(angle), vx: 0, vy: 0 });
  });
  return out;
}

/**
 * One step of the force layout: nodes repel, edges pull like springs, gravity
 * keeps everything near the origin. `alpha` (0..1) scales the step and decays
 * between calls; returns the total movement so callers can stop when settled.
 */
export function layoutStep(
  nodes: readonly GraphNode[],
  edges: readonly GraphEdge[],
  pos: Map<string, Point>,
  alpha: number,
): number {
  const list = nodes.map((n) => pos.get(n.id)!);
  const REPULSION = 2200;
  const SPRING = 0.05;
  const LENGTH = 70;
  const GRAVITY = 0.012;
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    for (let j = i + 1; j < list.length; j++) {
      const b = list[j];
      let dx = a.x - b.x;
      let dy = a.y - b.y;
      let d2 = dx * dx + dy * dy;
      if (d2 < 0.01) {
        dx = (i - j) * 0.1;
        dy = 0.1;
        d2 = dx * dx + dy * dy;
      }
      if (d2 > 250_000) continue;
      const f = (REPULSION * alpha) / d2;
      const d = Math.sqrt(d2);
      const fx = (dx / d) * f;
      const fy = (dy / d) * f;
      a.vx += fx;
      a.vy += fy;
      b.vx -= fx;
      b.vy -= fy;
    }
  }
  for (const e of edges) {
    const a = pos.get(e.source);
    const b = pos.get(e.target);
    if (!a || !b) continue;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const d = Math.sqrt(dx * dx + dy * dy) || 0.01;
    const f = (d - LENGTH) * SPRING * alpha;
    const fx = (dx / d) * f;
    const fy = (dy / d) * f;
    a.vx += fx;
    a.vy += fy;
    b.vx -= fx;
    b.vy -= fy;
  }
  let moved = 0;
  for (const p of list) {
    p.vx -= p.x * GRAVITY * alpha;
    p.vy -= p.y * GRAVITY * alpha;
    p.vx *= 0.6;
    p.vy *= 0.6;
    if (p.fixed) {
      p.vx = 0;
      p.vy = 0;
      continue;
    }
    p.x += p.vx;
    p.y += p.vy;
    moved += Math.abs(p.vx) + Math.abs(p.vy);
  }
  return moved;
}

/** Ids of the node and the nodes it shares an edge with. */
export function neighbourhood(id: string, edges: readonly GraphEdge[]): Set<string> {
  const out = new Set([id]);
  for (const e of edges) {
    if (e.source === id) out.add(e.target);
    if (e.target === id) out.add(e.source);
  }
  return out;
}

/**
 * Identifies the shape of a graph: the same nodes and edges give the same
 * string, whatever their order, so a re-index that changed nothing keeps the
 * saved layout.
 */
export function graphSignature(graph: GraphData): string {
  const nodes = graph.nodes.map((n) => n.id).sort();
  const edges = graph.edges.map((e) => (e.source < e.target ? `${e.source}>${e.target}` : `${e.target}>${e.source}`)).sort();
  return `${nodes.join("\n")}\n--\n${edges.join("\n")}`;
}
