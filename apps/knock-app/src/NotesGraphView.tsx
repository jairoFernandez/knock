import { useEffect, useMemo, useRef, useState } from "react";
import { t, tn } from "./i18n";
import type { NoteScope } from "./notesModel";
import type { NotesIndex } from "./noteRefs";
import {
  buildGraph,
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

const radius = (n: GraphNode) => (n.kind === "note" ? 4 + Math.min(10, Math.sqrt(n.degree) * 2.2) : 3.5 + Math.min(6, Math.sqrt(n.degree) * 1.5));

/** Force-directed map of how notes link to each other (and to tags, requests, flows). */
export function NotesGraph({ index, current, workspaceName, onOpenNote, onOpenTag, onOpenFile }: Props) {
  const [opts, setOpts] = useState<Stored>(readStored);
  const [query, setQuery] = useState("");
  const [hover, setHover] = useState<string | null>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [size, setSize] = useState({ w: 800, h: 600 });
  const [, setFrame] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  // fit() runs from the animation loop, whose closure predates later resizes.
  const sizeRef = useRef(size);
  const posRef = useRef<Map<string, Point>>(new Map());
  const alphaRef = useRef(1);
  const rafRef = useRef<number | null>(null);
  const fittedRef = useRef(false);
  const dragRef = useRef<
    | { kind: "pan"; startX: number; startY: number; view: View }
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
  const graph = useMemo(() => buildGraph(index, graphOpts), [index, graphOpts]);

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

  function kick(alpha = 1) {
    alphaRef.current = Math.max(alphaRef.current, alpha);
    if (rafRef.current !== null) return;
    const tick = () => {
      let steps = 0;
      let moved = 0;
      // A few steps per frame settles large graphs faster without stutter.
      while (steps < 3) {
        moved = layoutStep(graph.nodes, graph.edges, posRef.current, alphaRef.current);
        alphaRef.current *= 0.985;
        steps++;
      }
      setFrame((f) => f + 1);
      const settled = alphaRef.current < 0.03 || moved < 0.05 * Math.max(1, graph.nodes.length);
      if (settled && !dragRef.current) {
        rafRef.current = null;
        if (!fittedRef.current) {
          fittedRef.current = true;
          fit();
        }
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }

  useEffect(() => {
    posRef.current = seedPositions(graph.nodes, posRef.current);
    kick(posRef.current.size && fittedRef.current ? 0.5 : 1);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    };
  }, [graph]);

  useEffect(() => {
    fittedRef.current = false;
  }, [around, current?.scope, current?.name]);

  function fit() {
    const pts = graph.nodes.map((n) => posRef.current.get(n.id)).filter((p): p is Point => Boolean(p));
    if (!pts.length) return;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const pad = 60;
    const size = sizeRef.current;
    const k = Math.min(2, Math.max(0.15, Math.min((size.w - pad * 2) / (maxX - minX || 1), (size.h - pad * 2) / (maxY - minY || 1))));
    setView({ k, x: size.w / 2 - ((minX + maxX) / 2) * k, y: size.h / 2 - ((minY + maxY) / 2) * k });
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
      dragRef.current = { kind: "pan", startX: e.clientX, startY: e.clientY, view };
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    const d = dragRef.current;
    if (!d) return;
    if (d.kind === "pan") {
      setView({ ...d.view, x: d.view.x + e.clientX - d.startX, y: d.view.y + e.clientY - d.startY });
      return;
    }
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < 4) return;
    d.moved = true;
    const p = posRef.current.get(d.id);
    if (!p) return;
    const w = toWorld(e.clientX, e.clientY);
    p.x = w.x;
    p.y = w.y;
    p.fixed = true;
    kick(0.3);
  }

  function onPointerUp() {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d || d.kind !== "node") return;
    const p = posRef.current.get(d.id);
    if (p) p.fixed = false;
    if (d.moved) {
      kick(0.2);
      return;
    }
    const node = graph.nodes.find((n) => n.id === d.id);
    if (!node) return;
    if (node.kind === "note" && node.scope && node.name) onOpenNote(node.scope, node.name, Boolean(node.encrypted));
    else if (node.kind === "tag") onOpenTag(node.label);
    else if (node.kind === "request" || node.kind === "flow") onOpenFile?.(node.id.slice(node.kind.length + 1));
  }

  const q = query.trim().toLowerCase();
  const matches = useMemo(
    () => (q ? new Set(graph.nodes.filter((n) => n.label.toLowerCase().includes(q)).map((n) => n.id)) : null),
    [graph, q],
  );
  const lit = hover ? neighbourhood(hover, graph.edges) : null;
  const currentId = current ? noteId(current.scope, current.name) : null;
  const showAllLabels = view.k > 0.9 || graph.nodes.length <= 40;
  const noteCount = graph.nodes.filter((n) => n.kind === "note").length;
  const pos = posRef.current;

  function nodeTitle(n: GraphNode): string {
    if (n.kind === "tag") return t("Tag {tag}: click to list its notes", { tag: n.label });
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
                const on = lit ? lit.has(e.source) && lit.has(e.target) && (e.source === hover || e.target === hover) : false;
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
                const label = showAllLabels || n.id === hover || n.id === currentId || lit?.has(n.id) || matches?.has(n.id);
                const cls = [
                  "ng-node",
                  n.kind,
                  n.scope ?? "",
                  n.encrypted ? "encrypted" : "",
                  n.id === currentId ? "current" : "",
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
          <span className="notes-graph-hint">{t("Drag to move · scroll to zoom · click to open")}</span>
        </div>
      </div>
    </div>
  );
}
