import { useEffect, useMemo, useRef, useState } from "react";
import { t, tn } from "./i18n";
import type { NoteScope } from "./notesModel";
import type { NotesIndex } from "./noteRefs";
import {
  buildGraph,
  graphSignature,
  layoutStep,
  neighbourhood,
  noteId,
  seedPositions,
  type GraphNode,
  type GraphOptions,
  type Point,
} from "./notesGraph";

interface Props {
  index: NotesIndex;
  /** Where the layout is remembered: one per workspace (or global only). */
  cacheKey: string;
  /** The open note: highlighted, and the centre of the "around" view. */
  current: { scope: NoteScope; name: string } | null;
  workspaceName?: string;
  onOpenNote: (scope: NoteScope, name: string, encrypted: boolean) => void;
  onOpenTag: (tag: string) => void;
  onOpenFile?: (rel: string) => void;
}

interface Stored {
  tags: boolean;
  files: boolean;
  orphans: boolean;
  around: boolean;
  depth: number;
}

const STORE_KEY = "knock.notes.graph";
const DEFAULTS: Stored = { tags: false, files: false, orphans: true, around: false, depth: 2 };

function readStored(): Stored {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    return raw ? { ...DEFAULTS, ...(JSON.parse(raw) as Partial<Stored>) } : DEFAULTS;
  } catch {
    return DEFAULTS;
  }
}

interface View {
  x: number;
  y: number;
  k: number;
}

interface SavedLayout {
  sig: string;
  pos: Record<string, [number, number]>;
  view: View;
  at: number;
}

const LAYOUT_KEY = "knock.notes.graph.layout";
const MAX_LAYOUTS = 30;

function readLayouts(): Record<string, SavedLayout> {
  try {
    return JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "{}") as Record<string, SavedLayout>;
  } catch {
    return {};
  }
}

function writeLayouts(all: Record<string, SavedLayout>) {
  // Keep the most recently used ones: every "around this note" view is its own layout.
  const kept = Object.entries(all)
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, MAX_LAYOUTS);
  try {
    localStorage.setItem(LAYOUT_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {
    // only a convenience
  }
}

function loadLayout(key: string): SavedLayout | null {
  return readLayouts()[key] ?? null;
}

function saveLayout(key: string, sig: string, pos: ReadonlyMap<string, Point>, view: View) {
  if (!pos.size) return;
  const all = readLayouts();
  const round = (v: number) => Math.round(v * 10) / 10;
  all[key] = {
    sig,
    pos: Object.fromEntries([...pos].map(([id, p]) => [id, [round(p.x), round(p.y)]])),
    view,
    at: Date.now(),
  };
  writeLayouts(all);
}

function forgetLayout(key: string) {
  const all = readLayouts();
  delete all[key];
  writeLayouts(all);
}

const radius = (n: GraphNode) => (n.kind === "note" ? 4 + Math.min(10, Math.sqrt(n.degree) * 2.2) : 3.5 + Math.min(6, Math.sqrt(n.degree) * 1.5));

/** Force-directed map of how notes link to each other (and to tags, requests, flows). */
export function NotesGraph({ index, cacheKey, current, workspaceName, onOpenNote, onOpenTag, onOpenFile }: Props) {
  const [opts, setOpts] = useState<Stored>(readStored);
  const [query, setQuery] = useState("");
  const [hover, setHover] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [settling, setSettling] = useState(false);
  const [, setFrame] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  // fit() and save() run from the animation loop, whose closure predates later renders.
  const sizeRef = useRef(size);
  const viewRef = useRef(view);
  viewRef.current = view;
  const posRef = useRef<Map<string, Point>>(new Map());
  const alphaRef = useRef(1);
  const rafRef = useRef<number | null>(null);
  const fittedRef = useRef(false);
  const dragRef = useRef<
    | { kind: "pan"; startX: number; startY: number; view: View; moved: boolean }
    | { kind: "node"; id: string; startX: number; startY: number; moved: boolean }
    | null
  >(null);

  const around = opts.around && current !== null;
  const graphOpts: GraphOptions = useMemo(
    () => ({
      tags: opts.tags,
      files: opts.files,
      orphans: opts.orphans,
      focus: around && current ? { scope: current.scope, name: current.name, depth: opts.depth } : null,
    }),
    [opts, around, current],
  );
  const built = useMemo(() => buildGraph(index, graphOpts), [index, graphOpts]);
  const signature = useMemo(() => graphSignature(built), [built]);
  // The index is reloaded every few seconds; keep the same graph object (and
  // so the layout) until its nodes or links actually change.
  const graph = useMemo(() => built, [signature]);
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const layoutKey = `${cacheKey}|${opts.tags ? 1 : 0}${opts.files ? 1 : 0}${opts.orphans ? 1 : 0}|${
    around && current ? `${current.scope}:${current.name}:${opts.depth}` : "all"
  }`;
  const layoutKeyRef = useRef(layoutKey);
  layoutKeyRef.current = layoutKey;
  const signatureRef = useRef(signature);
  signatureRef.current = signature;

  function update(patch: Partial<Stored>) {
    setOpts((o) => {
      const next = { ...o, ...patch };
      try {
        localStorage.setItem(STORE_KEY, JSON.stringify(next));
      } catch {
        // only a convenience
      }
      return next;
    });
  }

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      sizeRef.current = { w: Math.max(100, width), h: Math.max(100, height) };
      setSize(sizeRef.current);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  function save() {
    saveLayout(layoutKeyRef.current, signatureRef.current, posRef.current, viewRef.current);
  }

  function kick(alpha = 1) {
    alphaRef.current = Math.max(alphaRef.current, alpha);
    if (rafRef.current !== null) return;
    setSettling(true);
    const tick = () => {
      const g = graphRef.current;
      let moved = 0;
      // A few steps per frame settles large graphs faster without stutter.
      for (let steps = 0; steps < 3; steps++) {
        moved = layoutStep(g.nodes, g.edges, posRef.current, alphaRef.current);
        alphaRef.current *= 0.985;
      }
      setFrame((f) => f + 1);
      const settled = alphaRef.current < 0.03 || moved < 0.05 * Math.max(1, g.nodes.length);
      if (settled && !dragRef.current) {
        rafRef.current = null;
        alphaRef.current = 0;
        setSettling(false);
        if (!fittedRef.current) {
          fittedRef.current = true;
          fit();
        }
        // After fit() has set the view in this same tick.
        window.setTimeout(save, 0);
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }

  function stop() {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
    setSettling(false);
  }

  useEffect(() => {
    const saved = loadLayout(layoutKey);
    const known = new Map<string, Point>(posRef.current);
    for (const [id, [x, y]] of Object.entries(saved?.pos ?? {})) {
      if (!known.has(id)) known.set(id, { x, y, vx: 0, vy: 0 });
    }
    posRef.current = seedPositions(graph.nodes, known);
    fittedRef.current = Boolean(saved);
    if (saved) setView(saved.view);
    if (saved?.sig === signature) {
      setFrame((f) => f + 1);
    } else {
      // Only new nodes need room when most of the layout is known.
      kick(saved ? 0.35 : 1);
    }
    const key = layoutKey;
    const sig = signature;
    return () => {
      stop();
      // Under the key it was laid out for: by now the refs may hold the next one.
      saveLayout(key, sig, posRef.current, viewRef.current);
    };
  }, [graph, layoutKey]);

  useEffect(() => {
    if (selectedId && !graph.nodes.some((n) => n.id === selectedId)) setSelectedId(null);
  }, [graph, selectedId]);

  useEffect(() => {
    const id = window.setTimeout(save, 400);
    return () => window.clearTimeout(id);
  }, [view]);

  function relayout() {
    stop();
    forgetLayout(layoutKey);
    posRef.current = seedPositions(graph.nodes, new Map());
    fittedRef.current = false;
    alphaRef.current = 0;
    kick(1);
  }

  function fit() {
    const pts = graphRef.current.nodes.map((n) => posRef.current.get(n.id)).filter((p): p is Point => Boolean(p));
    if (!pts.length) return;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const pad = 60;
    const size = sizeRef.current;
    const k = Math.min(2, Math.max(0.15, Math.min((size.w - pad * 2) / (maxX - minX || 1), (size.h - pad * 2) / (maxY - minY || 1))));
    const next = { k, x: size.w / 2 - ((minX + maxX) / 2) * k, y: size.h / 2 - ((minY + maxY) / 2) * k };
    viewRef.current = next;
    setView(next);
  }

  function toWorld(clientX: number, clientY: number) {
    const rect = wrapRef.current!.getBoundingClientRect();
    return { x: (clientX - rect.left - view.x) / view.k, y: (clientY - rect.top - view.y) / view.k };
  }

  function onWheel(e: React.WheelEvent) {
    const rect = wrapRef.current!.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const k = Math.min(4, Math.max(0.1, view.k * Math.exp(-e.deltaY * 0.0015)));
    setView({ k, x: mx - ((mx - view.x) / view.k) * k, y: my - ((my - view.y) / view.k) * k });
  }

  function onPointerDown(e: React.PointerEvent, id?: string) {
    if (e.button !== 0) return;
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
    if (id) {
      dragRef.current = { kind: "node", id, startX: e.clientX, startY: e.clientY, moved: false };
    } else {
      dragRef.current = { kind: "pan", startX: e.clientX, startY: e.clientY, view, moved: false };
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
    d.moved = true;
    if (d.kind === "pan") {
      setView({ ...d.view, x: d.view.x + e.clientX - d.startX, y: d.view.y + e.clientY - d.startY });
      return;
    }
    const p = posRef.current.get(d.id);
    if (!p) return;
    const w = toWorld(e.clientX, e.clientY);
    p.x = w.x;
    p.y = w.y;
    p.fixed = true;
    // Only the neighbours follow a little; the rest of the map stays put.
    kick(0.15);
  }

  function openNode(node: GraphNode) {
    if (node.kind === "note" && node.scope && node.name) onOpenNote(node.scope, node.name, Boolean(node.encrypted));
    else if (node.kind === "tag") onOpenTag(node.label);
    else if (node.kind === "request" || node.kind === "flow") onOpenFile?.(node.id.slice(node.kind.length + 1));
  }

  function onPointerUp() {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (d.kind === "pan") {
      if (!d.moved) setSelectedId(null);
      return;
    }
    const p = posRef.current.get(d.id);
    if (p) p.fixed = false;
    if (d.moved) {
      kick(0.1);
      return;
    }
    const node = graph.nodes.find((n) => n.id === d.id);
    if (!node) return;
    // First click selects; a second one on the same node opens it.
    if (selectedId === node.id) openNode(node);
    else setSelectedId(node.id);
  }

  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () => (q ? new Set(graph.nodes.filter((n) => n.label.toLowerCase().includes(q)).map((n) => n.id)) : null),
    [graph, q],
  );
  const focusId = hover ?? selectedId;
  const lit = focusId ? neighbourhood(focusId, graph.edges) : null;
  const currentId = current ? noteId(current.scope, current.name) : null;
  const showAllLabels = view.k > 0.9 || graph.nodes.length <= 40;
  const noteCount = graph.nodes.filter((n) => n.kind === "note").length;
  const pos = posRef.current;
  const selectedNode = selectedId ? graph.nodes.find((n) => n.id === selectedId) ?? null : null;
  const selectedNeighbours = selectedNode
    ? [...neighbourhood(selectedNode.id, graph.edges)]
        .filter((id) => id !== selectedNode.id)
        .map((id) => graph.nodes.find((n) => n.id === id)!)
        .filter(Boolean)
        .sort((a, b) => (a.kind === b.kind ? a.label.localeCompare(b.label) : a.kind === "note" ? -1 : 1))
    : [];

  function nodeKindLabel(n: GraphNode): string {
    if (n.kind === "tag") return t("Tag");
    if (n.kind === "request") return t("Request");
    if (n.kind === "flow") return t("Flow");
    const where = n.scope === "workspace" ? workspaceName || t("Workspace") : t("Global");
    return n.encrypted ? `${where} · ${t("Encrypted")}` : where;
  }

  function nodeTitle(n: GraphNode): string {
    if (n.kind === "tag") return t("Tag {tag}", { tag: n.label });
    if (n.kind === "request" || n.kind === "flow") return n.id.slice(n.kind.length + 1);
    const where = n.scope === "workspace" ? workspaceName || t("Workspace") : t("Global");
    return `${where} · ${n.label} · ${tn(n.degree, "{count} connection", "{count} connections")}`;
  }

  return (
    <div className="notes-graph">
      <div className="notes-graph-toolbar">
        <input
          className="kube-input notes-graph-search"
          placeholder={t("Highlight notes")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="notes-segmented">
          <button className={!around ? "active" : ""} onClick={() => update({ around: false })}>
            {t("All notes")}
          </button>
          <button
            className={around ? "active" : ""}
            disabled={!current}
            title={current ? undefined : t("Open a note to see what surrounds it")}
            onClick={() => update({ around: true })}
          >
            {t("Around this note")}
          </button>
        </div>
        {around && (
          <select
            className="notes-graph-depth"
            value={opts.depth}
            onChange={(e) => update({ depth: Number(e.target.value) })}
            title={t("Link distance")}
          >
            {[1, 2, 3].map((d) => (
              <option key={d} value={d}>
                {tn(d, "{count} hop", "{count} hops")}
              </option>
            ))}
          </select>
        )}
        <label className="notes-graph-toggle">
          <input type="checkbox" checked={opts.tags} onChange={(e) => update({ tags: e.target.checked })} />
          {t("Tags")}
        </label>
        <label className="notes-graph-toggle">
          <input type="checkbox" checked={opts.files} onChange={(e) => update({ files: e.target.checked })} />
          {t("Requests and flows")}
        </label>
        {!around && (
          <label className="notes-graph-toggle">
            <input type="checkbox" checked={opts.orphans} onChange={(e) => update({ orphans: e.target.checked })} />
            {t("Unlinked notes")}
          </label>
        )}
        <div className="notes-header-spacer" />
        <span className="notes-graph-count">
          {tn(noteCount, "{count} note", "{count} notes")} · {tn(graph.edges.length, "{count} link", "{count} links")}
        </span>
        <button
          className="notes-icon-btn"
          onClick={relayout}
          disabled={settling}
          title={t("Recalculate the layout from scratch")}
          aria-label={t("Recalculate the layout from scratch")}
        >
          {settling ? "…" : "↻"}
        </button>
        <button className="notes-icon-btn" onClick={fit} title={t("Fit to view")}>
          ⤢
        </button>
      </div>

      <div
        ref={wrapRef}
        className="notes-graph-canvas"
        onWheel={onWheel}
        onPointerDown={(e) => onPointerDown(e)}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
      >
        {graph.nodes.length === 0 ? (
          <div className="notes-graph-empty">{t("No links yet: write [[Note name]] in a note to connect it to another.")}</div>
        ) : (
          <svg width={size.w} height={size.h}>
            <g transform={`translate(${view.x},${view.y}) scale(${view.k})`}>
              {graph.edges.map((e) => {
                const a = pos.get(e.source);
                const b = pos.get(e.target);
                if (!a || !b) return null;
                const on = lit ? e.source === focusId || e.target === focusId : false;
                return (
                  <line
                    key={`${e.source}|${e.target}`}
                    className={`ng-edge ${e.kind}${on ? " lit" : ""}${lit && !on ? " dim" : ""}`}
                    x1={a.x}
                    y1={a.y}
                    x2={b.x}
                    y2={b.y}
                    strokeWidth={1 / Math.sqrt(view.k)}
                  />
                );
              })}
              {graph.nodes.map((n) => {
                const p = pos.get(n.id);
                if (!p) return null;
                const r = radius(n);
                const dim = (lit && !lit.has(n.id)) || (matches && !matches.has(n.id));
                const label =
                  showAllLabels || n.id === focusId || n.id === currentId || lit?.has(n.id) || matches?.has(n.id);
                const cls = [
                  "ng-node",
                  n.kind,
                  n.scope ?? "",
                  n.encrypted ? "encrypted" : "",
                  n.id === currentId ? "current" : "",
                  n.id === selectedId ? "selected" : "",
                  dim ? "dim" : "",
                  matches?.has(n.id) ? "match" : "",
                ]
                  .filter(Boolean)
                  .join(" ");
                return (
                  <g
                    key={n.id}
                    className={cls}
                    transform={`translate(${p.x},${p.y})`}
                    onPointerDown={(e) => onPointerDown(e, n.id)}
                    onPointerEnter={() => setHover(n.id)}
                    onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                  >
                    <title>{nodeTitle(n)}</title>
                    {n.kind === "tag" ? (
                      <rect x={-r} y={-r} width={r * 2} height={r * 2} rx={2} transform="rotate(45)" />
                    ) : n.kind === "note" ? (
                      <circle r={r} />
                    ) : (
                      <rect x={-r} y={-r} width={r * 2} height={r * 2} rx={1.5} />
                    )}
                    {label && (
                      <text y={r + 11 / view.k} fontSize={11 / view.k}>
                        {n.label.length > 32 ? `${n.label.slice(0, 31)}…` : n.label}
                      </text>
                    )}
                  </g>
                );
              })}
            </g>
          </svg>
        )}
        {selectedNode && (
          <div className="notes-graph-card" onPointerDown={(e) => e.stopPropagation()}>
            <div className="notes-graph-card-head">
              <span className={`ng-dot ${selectedNode.kind === "note" ? selectedNode.scope : selectedNode.kind}`} />
              <strong title={selectedNode.label}>{selectedNode.label}</strong>
              <button className="notes-icon-btn" onClick={() => setSelectedId(null)} aria-label={t("Close")}>
                ×
              </button>
            </div>
            <div className="notes-graph-card-meta">
              {nodeKindLabel(selectedNode)} · {tn(selectedNode.degree, "{count} connection", "{count} connections")}
            </div>
            {selectedNeighbours.length > 0 && (
              <div className="notes-graph-card-list">
                {selectedNeighbours.slice(0, 12).map((n) => (
                  <button
                    key={n.id}
                    onClick={() => setSelectedId(n.id)}
                    onMouseEnter={() => setHover(n.id)}
                    onMouseLeave={() => setHover((h) => (h === n.id ? null : h))}
                    title={nodeTitle(n)}
                  >
                    <span className={`ng-dot ${n.kind === "note" ? n.scope : n.kind}`} />
                    {n.label}
                  </button>
                ))}
                {selectedNeighbours.length > 12 && (
                  <span className="notes-graph-card-more">
                    {t("and {count} more", { count: selectedNeighbours.length - 12 })}
                  </span>
                )}
              </div>
            )}
            <button className="primary" onClick={() => openNode(selectedNode)}>
              {selectedNode.kind === "note"
                ? t("Open note")
                : selectedNode.kind === "tag"
                  ? t("Show notes with this tag")
                  : t("Open in the workspace")}{" "}
              →
            </button>
            <div className="notes-graph-card-hint">{t("Or click the node again")}</div>
          </div>
        )}
        <div className="notes-graph-legend">
          <span>
            <i className="ng-dot global" /> {t("Global")}
          </span>
          <span>
            <i className="ng-dot workspace" /> {workspaceName || t("Workspace")}
          </span>
          {opts.tags && (
            <span>
              <i className="ng-dot tag" /> {t("Tags")}
            </span>
          )}
          {opts.files && (
            <span>
              <i className="ng-dot request" /> {t("Requests and flows")}
            </span>
          )}
          <span className="notes-graph-hint">{t("Drag to move · scroll to zoom · click to select")}</span>
        </div>
      </div>
    </div>
  );
}
