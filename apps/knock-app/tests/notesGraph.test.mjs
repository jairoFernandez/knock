import test from "node:test";
import assert from "node:assert/strict";
import { buildGraph, graphSignature, layoutStep, neighbourhood, noteId, seedPositions } from "../.test-dist/src/notesGraph.js";

const note = (scope, name, extra = {}) => ({
  scope,
  name,
  encrypted: false,
  tags: [],
  headings: [],
  links: [],
  relations: [],
  ...extra,
});
const link = (scope, target) => ({ raw: `[[${target}]]`, kind: "note", scope, target });

const index = {
  notes: [
    note("global", "A", { links: [link("global", "B"), link("global", "B")], tags: ["infra"] }),
    note("global", "B", { links: [link("global", "A"), link("workspace", "C")] }),
    note("workspace", "C", { links: [{ raw: "[[request:login]]", kind: "request", target: "requests/login.toml" }] }),
    note("global", "D", { tags: ["infra"] }),
    note("global", "Lonely"),
    note("global", "Secret", { encrypted: true, tags: ["hidden"] }),
  ],
  requests: ["requests/login.toml"],
  flows: [],
};

const ids = (g) => g.nodes.map((n) => n.id).sort();

test("links become one undirected edge per pair, across scopes", () => {
  const g = buildGraph(index, { tags: false, files: false, orphans: false });
  assert.deepEqual(ids(g), [noteId("global", "A"), noteId("global", "B"), noteId("workspace", "C")].sort());
  assert.equal(g.edges.length, 2);
  assert.equal(g.nodes.find((n) => n.name === "B").degree, 2);
});

test("orphans, tags and files are opt-in; encrypted tags stay hidden", () => {
  const g = buildGraph(index, { tags: true, files: true, orphans: true });
  assert.ok(ids(g).includes(noteId("global", "Lonely")));
  assert.ok(ids(g).includes("tag:infra"));
  assert.ok(!ids(g).includes("tag:hidden"));
  const req = g.nodes.find((n) => n.kind === "request");
  assert.equal(req.label, "login");
  assert.equal(g.nodes.find((n) => n.id === "tag:infra").degree, 2);
});

test("focus keeps the neighbourhood without walking through tags", () => {
  const g = buildGraph(index, { tags: true, files: false, orphans: false, focus: { scope: "global", name: "A", depth: 1 } });
  assert.deepEqual(ids(g), [noteId("global", "A"), noteId("global", "B"), "tag:infra"].sort());
  const g2 = buildGraph(index, { tags: false, files: false, orphans: false, focus: { scope: "global", name: "A", depth: 2 } });
  assert.ok(ids(g2).includes(noteId("workspace", "C")));
  const alone = buildGraph(index, { tags: false, files: false, orphans: false, focus: { scope: "global", name: "Lonely", depth: 1 } });
  assert.deepEqual(ids(alone), [noteId("global", "Lonely")]);
});

test("layout settles and pulls linked nodes closer than unlinked ones", () => {
  const g = buildGraph(index, { tags: false, files: false, orphans: true });
  const pos = seedPositions(g.nodes, new Map());
  let alpha = 1;
  for (let i = 0; i < 400; i++) {
    layoutStep(g.nodes, g.edges, pos, alpha);
    alpha = Math.max(0.02, alpha * 0.99);
  }
  const dist = (a, b) => Math.hypot(pos.get(a).x - pos.get(b).x, pos.get(a).y - pos.get(b).y);
  const linked = dist(noteId("global", "A"), noteId("global", "B"));
  const unlinked = dist(noteId("global", "A"), noteId("global", "Lonely"));
  assert.ok(linked < unlinked, `${linked} < ${unlinked}`);
  for (const p of pos.values()) assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
});

test("seedPositions keeps known positions and neighbourhood includes the node", () => {
  const g = buildGraph(index, { tags: false, files: false, orphans: false });
  const prev = new Map([[noteId("global", "A"), { x: 5, y: 7, vx: 0, vy: 0 }]]);
  const pos = seedPositions(g.nodes, prev);
  assert.equal(pos.get(noteId("global", "A")).x, 5);
  assert.deepEqual([...neighbourhood(noteId("global", "B"), g.edges)].sort(), ids(g));
});

test("the signature ignores order and changes with the links", () => {
  const g = buildGraph(index, { tags: false, files: false, orphans: false });
  const shuffled = { nodes: [...g.nodes].reverse(), edges: g.edges.map((e) => ({ ...e, source: e.target, target: e.source })) };
  assert.equal(graphSignature(shuffled), graphSignature(g));
  const fewer = buildGraph({ ...index, notes: index.notes.filter((n) => n.name !== "C") }, { tags: false, files: false, orphans: false });
  assert.notEqual(graphSignature(fewer), graphSignature(g));
});
