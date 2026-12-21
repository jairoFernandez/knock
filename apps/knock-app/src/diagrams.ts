// Diagrams in notes, drawn by us (no libraries): Mermaid syntax for flowcharts,
// sequence, class, state, entity-relationship and pie diagrams, plus the
// PlantUML subset people write in ```uml blocks (sequence, class, state).
//
// Everything comes out as one SVG string that uses CSS classes (`dg-*`) and
// custom properties (`--dg-*`), so it follows the app theme and the exports.
// The output still goes through DOMPurify in the view.

import {
  arrowHead,
  edgeLabel,
  esc,
  labelSize,
  layoutGraph,
  LINE_H,
  n1,
  safeCss,
  splitLines,
  svgWrap,
  textBlock,
  textWidth,
  type Clip,
  type Dir,
  type LayoutNode,
  type Pt,
} from "./diagramLayout.js";
import { DiagramError, renderPie, renderSequence } from "./diagramSeq.js";

export { DiagramError };

// ---------------------------------------------------------------- graph model

type Shape =
  | "rect" | "round" | "stadium" | "subroutine" | "cylinder" | "circle" | "dcircle" | "diamond"
  | "hexagon" | "flag" | "para" | "paraAlt" | "trap" | "trapAlt" | "start" | "end" | "fork" | "note";

type Mark = "arrow" | "open" | "hollow" | "cross" | "circle" | "diamond" | "diamond-fill" | ((p: Pt, d: Pt) => string);

interface GNode {
  id: string;
  lines: string[];
  shape: Shape;
  cls: string[];
  style: string;
  /** Own drawing (class and entity boxes) and size. */
  custom?: { w: number; h: number; draw: (cx: number, cy: number) => string };
}

interface GEdge {
  from: string;
  to: string;
  label: string;
  dashed: boolean;
  thick: boolean;
  /** Marks at `from` and at `to`. */
  fromMark?: Mark;
  toMark?: Mark;
  fromText?: string;
  toText?: string;
}

interface GGroup {
  id: string;
  title: string;
  members: string[];
  parent?: string;
}

interface Graph {
  dir: Dir;
  nodes: Map<string, GNode>;
  edges: GEdge[];
  groups: GGroup[];
  classDefs: Map<string, string>;
}

function newGraph(dir: Dir = "TB"): Graph {
  return { dir, nodes: new Map(), edges: [], groups: [], classDefs: new Map() };
}

function dirOf(s: string | undefined, fallback: Dir): Dir {
  switch ((s ?? "").toUpperCase()) {
    case "TD":
    case "TB":
      return "TB";
    case "BT":
      return "BT";
    case "LR":
      return "LR";
    case "RL":
      return "RL";
    default:
      return fallback;
  }
}

function clean(s: string): string {
  let t = s.trim();
  if (t.length > 1 && t.startsWith('"') && t.endsWith('"')) t = t.slice(1, -1);
  if (t.length > 1 && t.startsWith("`") && t.endsWith("`")) t = t.slice(1, -1);
  return t.replace(/&quot;|#quot;/g, '"').replace(/&amp;/g, "&");
}

function strip(src: string): string[] {
  return src
    .split("\n")
    .map((l) => l.replace(/^\s*%%.*$/, "").replace(/\s+$/, ""))
    .filter((l) => l.trim() !== "");
}

// ---------------------------------------------------------------- flowchart

const SHAPES: [string, string, Shape][] = [
  ["(((", ")))", "dcircle"],
  ["((", "))", "circle"],
  ["([", "])", "stadium"],
  ["[(", ")]", "cylinder"],
  ["[[", "]]", "subroutine"],
  ["{{", "}}", "hexagon"],
  ["[/", "/]", "para"],
  ["[\\", "\\]", "paraAlt"],
  ["[/", "\\]", "trap"],
  ["[\\", "/]", "trapAlt"],
  ["(", ")", "round"],
  ["[", "]", "rect"],
  ["{", "}", "diamond"],
  [">", "]", "flag"],
];

const ID = /^[\wÀ-￿]+/;

function addNode(g: Graph, id: string, text?: string, shape?: Shape): GNode {
  let n = g.nodes.get(id);
  if (!n) {
    n = { id, lines: splitLines(id), shape: "rect", cls: [], style: "" };
    g.nodes.set(id, n);
  }
  if (text !== undefined) n.lines = splitLines(text);
  if (shape) n.shape = shape;
  return n;
}

interface EdgeOp {
  dashed: boolean;
  thick: boolean;
  head: Mark | undefined;
  tail: Mark | undefined;
  label: string;
  length: number;
}

function arrowKind(c: string | undefined): Mark | undefined {
  return c === ">" ? "arrow" : c === "x" ? "cross" : c === "o" ? "circle" : undefined;
}

// `>` ends an arrow wherever it is; `x` and `o` only when no name follows (`A --o B`, not `A --oB`).
const HEAD = String.raw`(?:(>)|([xo])(?!\w))?`;
const headOf = (m: RegExpExecArray, i: number): Mark | undefined => arrowKind(m[i] ?? m[i + 1]);

function edgeOp(s: string, p: number): { op: EdgeOp; end: number } | null {
  const rest = s.slice(p);
  let m: RegExpExecArray | null;
  // `-- text -->`, `== text ==>`, `-. text .->`
  if ((m = /^(--|==|-\.)\s+(.*?)\s+((?:-{2,}|={2,}|\.+-)(?:>|[xo](?!\w))?)(?=\s|$)/.exec(rest))) {
    const close = m[3];
    const dashed = m[1] === "-.";
    const thick = m[1] === "==";
    return {
      op: { dashed, thick, head: arrowKind(close.slice(-1)), tail: undefined, label: clean(m[2]), length: 1 },
      end: p + m[0].length,
    };
  }
  let dashed = false;
  let thick = false;
  let tail: Mark | undefined;
  let head: Mark | undefined;
  let len = 0;
  if ((m = new RegExp(String.raw`^(<)?(-\.+-)${HEAD}`).exec(rest))) {
    dashed = true;
    tail = m[1] ? "arrow" : undefined;
    head = headOf(m, 3);
  } else if ((m = new RegExp(String.raw`^(<)?(={2,})${HEAD}`).exec(rest))) {
    thick = true;
    tail = m[1] ? "arrow" : undefined;
    head = headOf(m, 3);
    len = m[2].length;
  } else if ((m = new RegExp(String.raw`^(<)?(-{2,})${HEAD}`).exec(rest))) {
    tail = m[1] ? "arrow" : undefined;
    head = headOf(m, 3);
    len = m[2].length;
  } else return null;
  let end = p + m[0].length;
  let label = "";
  const lab = /^\s*\|([^|]*)\|/.exec(s.slice(end));
  if (lab) {
    label = clean(lab[1]);
    end += lab[0].length;
  }
  return { op: { dashed, thick, head, tail, label, length: len }, end };
}

function parseNode(g: Graph, s: string, p: number, scope: string[]): { ids: string[]; end: number } | null {
  const ids: string[] = [];
  for (;;) {
    while (s[p] === " ") p++;
    const m = ID.exec(s.slice(p));
    if (!m) return ids.length ? { ids, end: p } : null;
    const id = m[0];
    p += id.length;
    let text: string | undefined;
    let shape: Shape | undefined;
    for (const [o, c, sh] of SHAPES) {
      if (!s.startsWith(o, p)) continue;
      let from = p + o.length;
      let close: number;
      if (s[from] === '"') {
        const q = s.indexOf('"', from + 1);
        close = q < 0 ? -1 : s.indexOf(c, q + 1);
      } else close = s.indexOf(c, from);
      if (close < 0) continue;
      text = clean(s.slice(from, close));
      shape = sh;
      from = close + c.length;
      p = from;
      break;
    }
    const n = addNode(g, id, text, shape);
    const cls = /^:::([\w-]+)/.exec(s.slice(p));
    if (cls) {
      n.cls.push(cls[1]);
      p += cls[0].length;
    }
    for (const gr of scope) {
      const grp = g.groups.find((x) => x.id === gr);
      if (grp && !grp.members.includes(id)) grp.members.push(id);
    }
    ids.push(id);
    let q = p;
    while (s[q] === " ") q++;
    if (s[q] === "&") p = q + 1;
    else return { ids, end: p };
  }
}

function parseFlow(src: string): Graph {
  const lines = strip(src);
  const head = /^\s*(?:graph|flowchart)(?:\s+(\w+))?\s*$/i.exec(lines[0] ?? "");
  if (!head) throw new DiagramError("a flowchart starts with `graph TD` or `flowchart LR`");
  const g = newGraph(dirOf(head[1], "TB"));
  const scope: string[] = [];
  let anon = 0;
  for (const raw of lines.slice(1)) {
    for (const stmt of raw.split(/;(?=(?:[^"]*"[^"]*")*[^"]*$)/)) {
      const line = stmt.trim();
      if (!line) continue;
      let m: RegExpExecArray | null;
      if ((m = /^subgraph\s+(.+)$/i.exec(line))) {
        const rest = m[1].trim();
        const t = /^([\wÀ-￿]+)\s*\[(.*)\]$/.exec(rest);
        const id = t ? t[1] : `sg${++anon}`;
        g.groups.push({ id, title: clean(t ? t[2] : rest), members: [], parent: scope[scope.length - 1] });
        scope.push(id);
        continue;
      }
      if (/^end$/i.test(line)) {
        scope.pop();
        continue;
      }
      if (/^(direction|linkStyle|click|accTitle|accDescr|title)\b/i.test(line)) continue;
      if ((m = /^classDef\s+(\S+)\s+(.+)$/.exec(line))) {
        for (const name of m[1].split(",")) g.classDefs.set(name, safeCss(m[2]));
        continue;
      }
      if ((m = /^class\s+(\S+)\s+(\S+)$/.exec(line))) {
        for (const id of m[1].split(",")) addNode(g, id).cls.push(m[2]);
        continue;
      }
      if ((m = /^style\s+(\S+)\s+(.+)$/.exec(line))) {
        for (const id of m[1].split(",")) addNode(g, id).style = safeCss(m[2]);
        continue;
      }
      let at = 0;
      let prev: string[] | null = null;
      let pendingOp: EdgeOp | null = null;
      for (;;) {
        const node = parseNode(g, line, at, scope);
        if (!node) break;
        if (prev && pendingOp) {
          for (const a of prev)
            for (const b of node.ids)
              g.edges.push({
                from: a,
                to: b,
                label: pendingOp.label,
                dashed: pendingOp.dashed,
                thick: pendingOp.thick,
                fromMark: pendingOp.tail,
                toMark: pendingOp.head,
              });
        }
        prev = node.ids;
        at = node.end;
        while (line[at] === " ") at++;
        if (at >= line.length) break;
        const op = edgeOp(line, at);
        if (!op) break;
        pendingOp = op.op;
        at = op.end;
      }
    }
  }
  if (!g.nodes.size) throw new DiagramError("empty flowchart: write lines like `A --> B`");
  return g;
}

// ---------------------------------------------------------------- state

function parseState(src: string, plantuml: boolean): Graph {
  const lines = strip(src).filter((l) => !/^\s*('|@startuml|@enduml|hide |skinparam|title\b)/i.test(l));
  const first = /^\s*stateDiagram(?:-v2)?\s*$/i.exec(lines[0] ?? "");
  const g = newGraph("TB");
  const scope: string[] = [];
  let anon = 0;
  const here = () => scope[scope.length - 1] ?? "root";
  const join = (id: string) => {
    for (const gr of scope) {
      const grp = g.groups.find((x) => x.id === gr);
      if (grp && !grp.members.includes(id)) grp.members.push(id);
    }
  };
  const state = (raw: string, role: "from" | "to"): string => {
    if (raw === "[*]") {
      const id = `${role === "from" ? "start" : "end"}~${here()}`;
      const n = addNode(g, id, "", role === "from" ? "start" : "end");
      n.lines = [];
      join(id);
      return id;
    }
    const id = clean(raw);
    const n = addNode(g, id);
    if (n.shape === "rect") n.shape = "round";
    join(id);
    return id;
  };
  for (const raw of first ? lines.slice(1) : lines) {
    const line = raw.trim();
    let m: RegExpExecArray | null;
    if ((m = /^direction\s+(\w+)$/i.exec(line))) {
      g.dir = dirOf(m[1], g.dir);
      continue;
    }
    if ((m = /^state\s+"([^"]+)"\s+as\s+([\wÀ-￿]+)\s*(\{)?$/i.exec(line))) {
      const id = state(m[2], "from");
      addNode(g, id, m[1]).shape = "round";
      if (m[3]) {
        g.groups.push({ id, title: m[1], members: [], parent: scope[scope.length - 1] });
        scope.push(id);
      }
      continue;
    }
    if ((m = /^state\s+([\wÀ-￿]+)\s*<<(choice|fork|join)>>$/i.exec(line))) {
      const id = state(m[1], "from");
      addNode(g, id, "", m[2].toLowerCase() === "choice" ? "diamond" : "fork").lines = [];
      continue;
    }
    if ((m = /^state\s+([\wÀ-￿]+)\s*\{$/i.exec(line))) {
      g.groups.push({ id: m[1], title: m[1], members: [], parent: scope[scope.length - 1] });
      scope.push(m[1]);
      continue;
    }
    if (line === "}") {
      scope.pop();
      continue;
    }
    if ((m = /^state\s+([\wÀ-￿]+)\s*(?::\s*(.*))?$/i.exec(line))) {
      const id = state(m[1], "from");
      if (m[2]) addNode(g, id).lines.push(m[2].trim());
      continue;
    }
    if (line === "--" || line === "||") continue;
    if ((m = /^note\s+(left of|right of|over)\s+([\wÀ-￿]+)\s*:\s*(.*)$/i.exec(line))) {
      const target = state(m[2], "from");
      const id = `note~${++anon}`;
      const n = addNode(g, id, m[3], "note");
      n.lines = splitLines(m[3]);
      join(id);
      g.edges.push({ from: target, to: id, label: "", dashed: true, thick: false });
      continue;
    }
    if ((m = /^(\[\*\]|[\wÀ-￿"][^\s]*?)\s*(-->|->)\s*(\[\*\]|[\wÀ-￿"][^\s:]*)\s*(?::\s*(.*))?$/.exec(line))) {
      const from = state(m[1], "from");
      const to = state(m[3], "to");
      g.edges.push({ from, to, label: (m[4] ?? "").trim(), dashed: false, thick: false, toMark: "arrow" });
      continue;
    }
    if ((m = /^([\wÀ-￿]+)\s*:\s*(.*)$/.exec(line))) {
      const id = state(m[1], "from");
      addNode(g, id).lines.push(m[2].trim());
      continue;
    }
    if (/^[\wÀ-￿]+$/.test(line)) state(line, "from");
  }
  void plantuml;
  if (!g.nodes.size) throw new DiagramError("no states: write lines like `[*] --> Idle`");
  // The first line of a described state is its title.
  for (const n of g.nodes.values()) if (n.shape === "round" && n.lines.length === 1) n.lines = [n.lines[0]];
  return g;
}

// ---------------------------------------------------------------- class

interface ClassInfo {
  name: string;
  label: string;
  annotation: string;
  attrs: string[];
  methods: string[];
}

function generic(s: string): string {
  return s.replace(/~([^~]+)~/g, "<$1>");
}

const CLASS_REL =
  /^("[^"]+"|[\w.$~<>-]+?)\s*(?:"([^"]*)"\s*)?(<\||\*|o|<|\|)?(--|\.\.)(\|>|\*|o|>|\|)?\s*(?:"([^"]*)"\s*)?("[^"]+"|[\w.$~<>-]+)\s*(?::\s*(.*))?$/;

function parseClass(src: string): Graph {
  const lines = strip(src).filter((l) => !/^\s*('|@startuml|@enduml|hide |skinparam|title\b|namespace\b|package\b|note\b)/i.test(l));
  const first = /^\s*classDiagram(?:-v2)?\s*$/i.exec(lines[0] ?? "");
  const g = newGraph("TB");
  const classes = new Map<string, ClassInfo>();
  const cls = (raw: string): ClassInfo => {
    const name = clean(raw).replace(/~.*$/, (t) => t);
    let c = classes.get(name);
    if (!c) {
      c = { name, label: generic(name), annotation: "", attrs: [], methods: [] };
      classes.set(name, c);
    }
    return c;
  };
  const member = (c: ClassInfo, text: string) => {
    const t = text.trim();
    if (!t) return;
    const ann = /^<<(.+)>>$/.exec(t);
    if (ann) c.annotation = ann[1];
    else if (t.includes("(")) c.methods.push(generic(t));
    else c.attrs.push(generic(t));
  };
  let open: ClassInfo | null = null;
  for (const raw of first ? lines.slice(1) : lines) {
    const line = raw.trim();
    let m: RegExpExecArray | null;
    if (open) {
      if (line === "}" || line.startsWith("}")) open = null;
      else member(open, line.replace(/^\{(static|abstract)\}\s*/i, ""));
      continue;
    }
    if (/^direction\s+/i.test(line)) {
      g.dir = dirOf(line.split(/\s+/)[1], "TB");
      continue;
    }
    if ((m = /^(?:(abstract)\s+)?(class|interface|enum|abstract)\s+("[^"]+"|[\w.$~<>-]+)(?:\s*\["([^"]*)"\])?(?:\s*<<([^>]+)>>)?\s*(\{)?\s*$/i.exec(line))) {
      const c = cls(m[3]);
      if (m[4]) c.label = m[4];
      const kind = m[2].toLowerCase();
      if (kind === "interface") c.annotation = "interface";
      else if (kind === "enum") c.annotation = "enumeration";
      else if (kind === "abstract" || m[1]) c.annotation = "abstract";
      if (m[5]) c.annotation = m[5];
      if (m[6]) open = c;
      continue;
    }
    if ((m = /^<<([^>]+)>>\s+(\S+)$/.exec(line))) {
      cls(m[2]).annotation = m[1];
      continue;
    }
    if ((m = CLASS_REL.exec(line)) && (m[3] || m[5] || m[4])) {
      const a = cls(m[1]);
      const b = cls(m[7]);
      g.edges.push(classEdge(a.name, b.name, m[3], m[4], m[5], m[2], m[6], m[8]));
      continue;
    }
    if ((m = /^("[^"]+"|[\w.$~<>-]+)\s*:\s*(.*)$/.exec(line))) {
      member(cls(m[1]), m[2].replace(/^\{(static|abstract)\}\s*/i, ""));
      continue;
    }
    if ((m = /^("[^"]+"|[\w.$~<>-]+)\s*\{$/.exec(line))) {
      open = cls(m[1]);
      continue;
    }
    if (/^[\w.$~<>-]+$/.test(line)) cls(line);
  }
  if (!classes.size) throw new DiagramError("no classes: write `class Name { ... }` or `A <|-- B`");
  for (const c of classes.values()) g.nodes.set(c.name, classNode(c));
  return g;
}

function classEdge(a: string, b: string, l: string | undefined, line: string, r: string | undefined, ca?: string, cb?: string, label?: string): GEdge {
  const dashed = line === "..";
  const kind = (d: string | undefined): Mark | undefined =>
    d === "<|" || d === "|>" || d === "|" ? "hollow" : d === "*" ? "diamond-fill" : d === "o" ? "diamond" : d === "<" || d === ">" ? "open" : undefined;
  const markL = kind(l);
  const markR = kind(r);
  const owner = (d: string | undefined) => d === "<|" || d === "|>" || d === "|" || d === "*" || d === "o";
  // The end that owns the relation (parent, whole) goes on top.
  const flip = !owner(l) && owner(r) ? true : !owner(l) && !owner(r) && l === "<" && !r;
  const e: GEdge = flip
    ? { from: b, to: a, label: (label ?? "").trim(), dashed, thick: false, fromMark: markR, toMark: markL, fromText: cb, toText: ca }
    : { from: a, to: b, label: (label ?? "").trim(), dashed, thick: false, fromMark: markL, toMark: markR, fromText: ca, toText: cb };
  return e;
}

function classNode(c: ClassInfo): GNode {
  const head = [...(c.annotation ? [`«${c.annotation}»`] : []), c.label];
  const rows = [...c.attrs, ...c.methods];
  const w = Math.max(
    ...head.map((l) => textWidth(l, 13) + 28),
    ...rows.map((l) => textWidth(l, 12) + 20),
    70,
  );
  const headH = head.length * LINE_H + 12;
  const empty = !rows.length;
  const sec = (n: number) => (empty ? 0 : n ? n * 16 + 10 : 8);
  const attrH = sec(c.attrs.length);
  const methH = sec(c.methods.length);
  const h = headH + attrH + methH;
  return {
    id: c.name,
    lines: [c.label],
    shape: "rect",
    cls: [],
    style: "",
    custom: {
      w,
      h,
      draw: (cx, cy) => {
        const x = cx - w / 2;
        const y = cy - h / 2;
        let out = `<rect class="dg-node" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="3"/>`;
        if (!empty)
          out += `<path class="dg-edge" d="M${n1(x)},${n1(y + headH)} h${n1(w)} M${n1(x)},${n1(y + headH + attrH)} h${n1(w)}"/>`;
        head.forEach((l, i) => {
          const isName = i === head.length - 1;
          out += `<text class="dg-text${isName ? " dg-bold" : " dg-small"}" x="${n1(cx)}" y="${n1(y + 6 + LINE_H / 2 + i * LINE_H)}" text-anchor="middle" dominant-baseline="central">${esc(l)}</text>`;
        });
        const list = (items: string[], top: number) =>
          items
            .map(
              (t, i) =>
                `<text class="dg-text dg-small dg-mono" x="${n1(x + 10)}" y="${n1(top + 5 + 8 + i * 16)}" dominant-baseline="central">${esc(t)}</text>`,
            )
            .join("");
        return out + list(c.attrs, y + headH) + list(c.methods, y + headH + attrH);
      },
    },
  };
}

// ---------------------------------------------------------------- ER

type Card = "one" | "zeroone" | "many" | "zeromany";

function cardOf(tok: string): Card {
  if (tok === "||") return "one";
  if (tok === "|o" || tok === "o|") return "zeroone";
  if (tok === "}|" || tok === "|{") return "many";
  return "zeromany";
}

/** Crow's foot marks; `p` touches the entity, `d` points into it. */
function cardMark(kind: Card): (p: Pt, d: Pt) => string {
  return (p, d) => {
    const nx = -d.y;
    const ny = d.x;
    const at = (back: number, side: number): string =>
      `${n1(p.x - d.x * back + nx * side)},${n1(p.y - d.y * back + ny * side)}`;
    const bar = (back: number) => `M${at(back, -6)} L${at(back, 6)}`;
    const foot = `M${at(12, 0)} L${at(0, 7)} M${at(12, 0)} L${at(0, -7)} M${at(12, 0)} L${at(0, 0)}`;
    const circle = (back: number) =>
      `<circle class="dg-head hollow" cx="${n1(p.x - d.x * back)}" cy="${n1(p.y - d.y * back)}" r="4.5"/>`;
    switch (kind) {
      case "one":
        return `<path class="dg-edge" d="${bar(7)} ${bar(12)}"/>`;
      case "zeroone":
        return `<path class="dg-edge" d="${bar(7)}"/>${circle(14.5)}`;
      case "many":
        return `<path class="dg-edge" d="${foot} ${bar(14)}"/>`;
      case "zeromany":
        return `<path class="dg-edge" d="${foot}"/>${circle(17)}`;
    }
  };
}

function parseEr(src: string): Graph {
  const lines = strip(src).filter((l) => !/^\s*('|@startuml|@enduml|title\b)/i.test(l));
  if (!/^\s*erDiagram\s*$/i.test(lines[0] ?? "")) throw new DiagramError("an ER diagram starts with `erDiagram`");
  const g = newGraph("TB");
  const attrs = new Map<string, string[][]>();
  const ent = (raw: string) => {
    const id = clean(raw);
    if (!attrs.has(id)) attrs.set(id, []);
    return id;
  };
  let open: string | null = null;
  for (const raw of lines.slice(1)) {
    const line = raw.trim();
    let m: RegExpExecArray | null;
    if (open) {
      if (line === "}") open = null;
      else {
        const am = /^(\S+)\s+(\S+)(?:\s+([A-Z, ]+?))?(?:\s+"([^"]*)")?$/.exec(line);
        if (am) attrs.get(open)!.push([am[1], am[2], (am[3] ?? "").trim(), am[4] ?? ""]);
      }
      continue;
    }
    if ((m = /^("[^"]+"|[\w-]+)\s*\{$/.exec(line))) {
      open = ent(m[1]);
      continue;
    }
    if ((m = /^("[^"]+"|[\w-]+)\s+(\|\||\|o|\}\||\}o)(--|\.\.)(\|\||o\||\|\{|o\{)\s+("[^"]+"|[\w-]+)\s*(?::\s*(.*))?$/.exec(line))) {
      const a = ent(m[1]);
      const b = ent(m[5]);
      g.edges.push({
        from: a,
        to: b,
        label: clean(m[6] ?? ""),
        dashed: m[3] === "..",
        thick: false,
        fromMark: cardMark(cardOf(m[2])),
        toMark: cardMark(cardOf(m[4])),
      });
      continue;
    }
    if (/^("[^"]+"|[\w-]+)$/.test(line)) ent(line);
  }
  if (!attrs.size) throw new DiagramError("no entities: write `A ||--o{ B : has`");
  for (const [name, rows] of attrs) g.nodes.set(name, entityNode(name, rows));
  return g;
}

function entityNode(name: string, rows: string[][]): GNode {
  const col = (i: number) => Math.max(0, ...rows.map((r) => textWidth(r[i], 12)));
  const c0 = col(0);
  const c1 = col(1);
  const c2 = col(2);
  const gapW = 14;
  const w = Math.max(textWidth(name, 13) + 32, c0 + c1 + c2 + gapW * (c2 ? 3 : 2) + 8, 90);
  const headH = 28;
  const h = headH + (rows.length ? rows.length * 18 + 8 : 6);
  return {
    id: name,
    lines: [name],
    shape: "rect",
    cls: [],
    style: "",
    custom: {
      w,
      h,
      draw: (cx, cy) => {
        const x = cx - w / 2;
        const y = cy - h / 2;
        let out = `<rect class="dg-node" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="3"/>`;
        out += `<path class="dg-edge" d="M${n1(x)},${n1(y + headH)} h${n1(w)}"/>`;
        out += `<text class="dg-text dg-bold" x="${n1(cx)}" y="${n1(y + headH / 2)}" text-anchor="middle" dominant-baseline="central">${esc(name)}</text>`;
        rows.forEach((r, i) => {
          const ty = y + headH + 4 + 9 + i * 18;
          const cell = (t: string, tx: number, cls = "dg-text dg-small") =>
            t ? `<text class="${cls}" x="${n1(tx)}" y="${n1(ty)}" dominant-baseline="central">${esc(t)}</text>` : "";
          out += cell(r[0], x + 10, "dg-text dg-small dg-dim");
          out += cell(r[1], x + 10 + c0 + gapW);
          out += cell(r[2], x + 10 + c0 + c1 + gapW * 2, "dg-text dg-small dg-bold");
        });
        return out;
      },
    },
  };
}

// ---------------------------------------------------------------- drawing

function sizeOf(n: GNode, dir: Dir): { w: number; h: number; clip: Clip } {
  if (n.custom) return { w: n.custom.w, h: n.custom.h, clip: "rect" };
  const tw = Math.max(0, ...n.lines.map((l) => textWidth(l)));
  const th = Math.max(n.lines.length, 1) * LINE_H;
  switch (n.shape) {
    case "circle":
      return { w: Math.max(tw + 24, th + 20), h: Math.max(tw + 24, th + 20), clip: "ellipse" };
    case "dcircle":
      return { w: Math.max(tw + 32, th + 28), h: Math.max(tw + 32, th + 28), clip: "ellipse" };
    case "diamond":
      return n.lines.length && n.lines.some(Boolean)
        ? { w: (tw + 24) * 1.45, h: (th + 16) * 1.7, clip: "diamond" }
        : { w: 26, h: 26, clip: "diamond" };
    case "hexagon":
      return { w: tw + 44, h: th + 20, clip: "rect" };
    case "flag":
    case "para":
    case "paraAlt":
    case "trap":
    case "trapAlt":
      return { w: tw + 44, h: th + 20, clip: "rect" };
    case "cylinder":
      return { w: tw + 28, h: th + 34, clip: "rect" };
    case "subroutine":
      return { w: tw + 40, h: th + 20, clip: "rect" };
    case "start":
      return { w: 16, h: 16, clip: "ellipse" };
    case "end":
      return { w: 22, h: 22, clip: "ellipse" };
    case "fork":
      return dir === "LR" || dir === "RL" ? { w: 6, h: 54, clip: "rect" } : { w: 54, h: 6, clip: "rect" };
    default:
      return { w: Math.max(tw + 28, 44), h: th + 20, clip: "rect" };
  }
}

function drawNode(g: Graph, n: GNode, cx: number, cy: number, w: number, h: number): string {
  if (n.custom) return n.custom.draw(cx, cy);
  const css = [...n.cls.map((c) => g.classDefs.get(c) ?? ""), n.style].filter(Boolean).join(";");
  const st = css ? ` style="${esc(css)}"` : "";
  const x = cx - w / 2;
  const y = cy - h / 2;
  const poly = (pts: [number, number][]) =>
    `<polygon class="dg-node" points="${pts.map(([px, py]) => `${n1(px)},${n1(py)}`).join(" ")}"${st}/>`;
  let body: string;
  switch (n.shape) {
    case "round":
      body = `<rect class="dg-node" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="10"${st}/>`;
      break;
    case "stadium":
      body = `<rect class="dg-node" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="${n1(h / 2)}"${st}/>`;
      break;
    case "subroutine":
      body =
        `<rect class="dg-node" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="2"${st}/>` +
        `<path class="dg-edge" d="M${n1(x + 8)},${n1(y)} v${n1(h)} M${n1(x + w - 8)},${n1(y)} v${n1(h)}"/>`;
      break;
    case "cylinder": {
      const ry = 7;
      body =
        `<path class="dg-node" d="M${n1(x)},${n1(y + ry)} a${n1(w / 2)},${ry} 0 0 1 ${n1(w)},0 v${n1(h - 2 * ry)} a${n1(w / 2)},${ry} 0 0 1 ${n1(-w)},0 z"${st}/>` +
        `<path class="dg-edge" d="M${n1(x)},${n1(y + ry)} a${n1(w / 2)},${ry} 0 0 0 ${n1(w)},0"/>`;
      break;
    }
    case "circle":
      body = `<ellipse class="dg-node" cx="${n1(cx)}" cy="${n1(cy)}" rx="${n1(w / 2)}" ry="${n1(h / 2)}"${st}/>`;
      break;
    case "dcircle":
      body =
        `<ellipse class="dg-node" cx="${n1(cx)}" cy="${n1(cy)}" rx="${n1(w / 2)}" ry="${n1(h / 2)}"${st}/>` +
        `<ellipse class="dg-edge" cx="${n1(cx)}" cy="${n1(cy)}" rx="${n1(w / 2 - 5)}" ry="${n1(h / 2 - 5)}"/>`;
      break;
    case "diamond":
      body = poly([[cx, y], [x + w, cy], [cx, y + h], [x, cy]]);
      break;
    case "hexagon":
      body = poly([[x + 14, y], [x + w - 14, y], [x + w, cy], [x + w - 14, y + h], [x + 14, y + h], [x, cy]]);
      break;
    case "flag":
      body = poly([[x + 14, y], [x + w, y], [x + w, y + h], [x + 14, y + h], [x, cy]]);
      break;
    case "para":
      body = poly([[x + 12, y], [x + w, y], [x + w - 12, y + h], [x, y + h]]);
      break;
    case "paraAlt":
      body = poly([[x, y], [x + w - 12, y], [x + w, y + h], [x + 12, y + h]]);
      break;
    case "trap":
      body = poly([[x + 12, y], [x + w - 12, y], [x + w, y + h], [x, y + h]]);
      break;
    case "trapAlt":
      body = poly([[x, y], [x + w, y], [x + w - 12, y + h], [x + 12, y + h]]);
      break;
    case "start":
      return `<circle class="dg-solid" cx="${n1(cx)}" cy="${n1(cy)}" r="8"/>`;
    case "end":
      return (
        `<circle class="dg-node" cx="${n1(cx)}" cy="${n1(cy)}" r="10"/>` +
        `<circle class="dg-solid" cx="${n1(cx)}" cy="${n1(cy)}" r="5.5"/>`
      );
    case "fork":
      return `<rect class="dg-solid" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="2"/>`;
    case "note":
      body = `<rect class="dg-note" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="3"${st}/>`;
      break;
    default:
      body = `<rect class="dg-node" x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}" rx="3"${st}/>`;
  }
  const textStyle = /--dg-text:([^;]+)/.exec(css);
  return body + textBlock(n.lines, cx, cy, "dg-text", textStyle ? ` style="fill:${esc(textStyle[1])}"` : "");
}

function drawMark(m: Mark, p: Pt, d: Pt): string {
  return typeof m === "function" ? m(p, d) : arrowHead(p, d, m);
}

function renderGraph(g: Graph, label: string): string {
  const sizes = new Map<string, { w: number; h: number; clip: Clip }>();
  const lnodes: LayoutNode[] = [];
  for (const n of g.nodes.values()) {
    const s = sizeOf(n, g.dir);
    sizes.set(n.id, s);
    lnodes.push({ id: n.id, ...s });
  }
  const edges = g.edges.filter((e) => g.nodes.has(e.from) && g.nodes.has(e.to));
  const lay = layoutGraph(
    lnodes,
    edges.map((e) => ({
      from: e.from,
      to: e.to,
      labelW: e.label ? labelSize(e.label) : e.fromText || e.toText ? 30 : 0,
    })),
    g.dir,
  );

  // Edges come back in layout order for the non-loop ones; match them by endpoints.
  const pool = [...lay.edges];
  const take = (e: GEdge) => {
    const i = pool.findIndex((p) => p.from === e.from && p.to === e.to);
    return i < 0 ? undefined : pool.splice(i, 1)[0];
  };

  // Groups wrap their members (nested ones first drawn behind).
  const boxes = new Map<string, { x0: number; y0: number; x1: number; y1: number }>();
  const members = (gr: GGroup): string[] => [
    ...gr.members,
    ...g.groups.filter((c) => c.parent === gr.id).flatMap((c) => members(c)),
  ];
  const depth = (gr: GGroup): number => (gr.parent ? 1 + depth(g.groups.find((x) => x.id === gr.parent)!) : 0);
  let width = lay.width;
  let height = lay.height;
  let groupsSvg = "";
  const sorted = [...g.groups].sort((a, b) => depth(a) - depth(b));
  const maxDepth = Math.max(0, ...g.groups.map(depth));
  for (const gr of sorted) {
    const ms = members(gr).map((id) => lay.nodes.get(id)).filter((n): n is NonNullable<typeof n> => !!n);
    if (!ms.length) continue;
    const pad = 16 + (maxDepth - depth(gr)) * 6;
    const x0 = Math.min(...ms.map((n) => n.x - n.w / 2)) - pad;
    const y0 = Math.min(...ms.map((n) => n.y - n.h / 2)) - pad - 16;
    const x1 = Math.max(...ms.map((n) => n.x + n.w / 2)) + pad;
    const y1 = Math.max(...ms.map((n) => n.y + n.h / 2)) + pad;
    const w = Math.max(x1 - x0, textWidth(gr.title) + 24);
    boxes.set(gr.id, { x0, y0, x1: x0 + w, y1 });
    groupsSvg +=
      `<rect class="dg-group" x="${n1(x0)}" y="${n1(y0)}" width="${n1(w)}" height="${n1(y1 - y0)}" rx="6"/>` +
      `<text class="dg-text dg-small dg-bold" x="${n1(x0 + 10)}" y="${n1(y0 + 12)}" dominant-baseline="central">${esc(gr.title)}</text>`;
  }
  // Groups may stick out to the left/top: shift everything into view.
  let dx = 0;
  let dy = 0;
  boxes.forEach((b) => {
    dx = Math.max(dx, 8 - b.x0);
    dy = Math.max(dy, 8 - b.y0);
    width = Math.max(width, b.x1 + 8);
    height = Math.max(height, b.y1 + 8);
  });

  let edgesSvg = "";
  let labelsSvg = "";
  for (const e of edges) {
    const pe = take(e);
    if (!pe) continue;
    edgesSvg += `<path class="dg-edge${e.dashed ? " dotted" : ""}${e.thick ? " thick" : ""}" d="${pe.d}"/>`;
    if (e.toMark) edgesSvg += drawMark(e.toMark, pe.end, pe.endDir);
    if (e.fromMark) edgesSvg += drawMark(e.fromMark, pe.start, { x: -pe.startDir.x, y: -pe.startDir.y });
    // Cardinalities sit beside the line, just off the node.
    const note = (text: string | undefined, at: Pt, away: Pt) => {
      if (!text) return "";
      const vertical = Math.abs(away.y) >= Math.abs(away.x);
      const x = vertical ? at.x + 8 : at.x + away.x * 16;
      const y = vertical ? at.y + away.y * 16 : at.y - 11;
      return `<text class="dg-text dg-small" x="${n1(x)}" y="${n1(y)}" text-anchor="${vertical ? "start" : "middle"}" dominant-baseline="central">${esc(text)}</text>`;
    };
    labelsSvg += note(e.fromText, pe.start, pe.startDir) + note(e.toText, pe.end, { x: -pe.endDir.x, y: -pe.endDir.y });
    if (e.label) labelsSvg += edgeLabel(e.label, pe.label);
  }

  let nodesSvg = "";
  for (const n of g.nodes.values()) {
    const p = lay.nodes.get(n.id);
    if (p) nodesSvg += drawNode(g, n, p.x, p.y, p.w, p.h);
  }
  const inner = groupsSvg + edgesSvg + nodesSvg + labelsSvg;
  const shifted = dx || dy ? `<g transform="translate(${n1(dx)},${n1(dy)})">${inner}</g>` : inner;
  return svgWrap(width + dx, height + dy, shifted, label);
}

// ---------------------------------------------------------------- entry

const KINDS = ["flow", "sequence", "class", "state", "er", "pie"] as const;
type Kind = (typeof KINDS)[number];

function detect(src: string, uml: boolean): { kind: Kind; src: string; plantuml: boolean } {
  let lines = src.replace(/\r/g, "").split("\n");
  // Mermaid front matter and init directives.
  if (lines[0]?.trim() === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) lines = lines.slice(end + 1);
  }
  lines = lines.filter((l) => !/^\s*%%\{.*\}%%\s*$/.test(l));
  const text = lines.join("\n");
  const word = /^\s*(?:%%.*\n\s*)*([A-Za-z@][\w@-]*)/.exec(text)?.[1] ?? "";
  const w = word.toLowerCase();
  if (w === "graph" || w === "flowchart") return { kind: "flow", src: text, plantuml: false };
  if (w === "sequencediagram") return { kind: "sequence", src: text, plantuml: false };
  if (w === "classdiagram" || w === "classdiagram-v2") return { kind: "class", src: text, plantuml: false };
  if (w === "statediagram" || w === "statediagram-v2") return { kind: "state", src: text, plantuml: false };
  if (w === "erdiagram") return { kind: "er", src: text, plantuml: false };
  if (w === "pie") return { kind: "pie", src: text, plantuml: false };
  if (uml || w === "@startuml") {
    const body = text.replace(/^\s*@startuml.*$/im, "").replace(/^\s*@enduml.*$/im, "");
    if (/\b(class|interface|enum|abstract)\s+\S+|<\|--|--\|>|\*--|--\*|\bo--|--o\b/.test(body) && !/\bparticipant\b|\bactor\b/.test(body))
      return { kind: "class", src: body, plantuml: true };
    if (/\[\*\]|^\s*state\s/m.test(body)) return { kind: "state", src: body, plantuml: true };
    if (/->|<-|\bparticipant\b|\bactor\b|\bactivate\b/.test(body)) return { kind: "sequence", src: body, plantuml: true };
    throw new DiagramError("UML: only sequence, class and state diagrams are supported");
  }
  throw new DiagramError(
    word
      ? `diagram type “${word}” is not supported (flowchart, sequence, class, state, ER and pie are)`
      : "empty diagram",
  );
}

/** SVG for a diagram written in Mermaid (or PlantUML) syntax. Throws `DiagramError`. */
export function renderDiagram(src: string, lang: "mermaid" | "uml" = "mermaid"): string {
  if (src.length > 60_000) throw new DiagramError("diagram too large");
  const d = detect(src, lang === "uml");
  switch (d.kind) {
    case "flow":
      return renderGraph(parseFlow(d.src), "Flowchart");
    case "sequence":
      return renderSequence(d.src, d.plantuml);
    case "class":
      return renderGraph(parseClass(d.src), "Class diagram");
    case "state":
      return renderGraph(parseState(d.src, d.plantuml), "State diagram");
    case "er":
      return renderGraph(parseEr(d.src), "Entity-relationship diagram");
    case "pie":
      return renderPie(d.src);
  }
}
