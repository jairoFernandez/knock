import test from "node:test";
import assert from "node:assert/strict";
import {
  authorsLabel,
  maskSecrets,
  backlinksOf,
  completeRef,
  refContext,
  refLabel,
  refTo,
  resolveRef,
  sameHeading,
  suggestRefs,
} from "../.test-dist/src/noteRefs.js";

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

const index = {
  notes: [
    note("workspace", "Deploy", { headings: ["Pasos", "Rollback"] }),
    note("workspace", "Todo", {
      links: [
        { raw: "[[Deploy]]", kind: "note", scope: "workspace", target: "Deploy" },
        { raw: "[[deploy]]", kind: "note", scope: "workspace", target: "Deploy" },
      ],
    }),
    note("global", "Todo"),
    note("global", "C# tips", { headings: ["Async"] }),
    note("global", "Llaves", { encrypted: true }),
  ],
  requests: ["requests/users/create.toml"],
  flows: ["flows/signup.toml"],
};

test("references resolve in their own scope first, then in the other", () => {
  assert.deepEqual(resolveRef(index, "workspace", "todo"), { kind: "note", scope: "workspace", name: "Todo", heading: null });
  assert.equal(resolveRef(index, "global", "Todo").scope, "global");
  assert.equal(resolveRef(index, "workspace", "global:Todo|x").scope, "global");
  assert.equal(resolveRef(index, "global", "Deploy#Pasos").heading, "Pasos");
});

test("# in names is told apart from headings", () => {
  assert.deepEqual(resolveRef(index, "global", "C# tips#Async"), { kind: "note", scope: "global", name: "C# tips", heading: "Async" });
  assert.equal(resolveRef(index, "global", "C# tips").heading, null);
  assert.deepEqual(resolveRef(index, "global", "#Local"), { kind: "self", heading: "Local" });
});

test("requests and flows resolve to workspace files", () => {
  assert.deepEqual(resolveRef(index, "global", "request:users/create"), { kind: "request", path: "requests/users/create.toml" });
  assert.deepEqual(resolveRef(index, "global", "flow:signup"), { kind: "flow", path: "flows/signup.toml" });
  assert.deepEqual(resolveRef(index, "global", "flow:nope"), { kind: "broken", create: null });
});

test("a broken reference knows which note would fix it", () => {
  assert.deepEqual(resolveRef(index, "workspace", "Nueva#Sec|x"), { kind: "broken", create: { scope: "workspace", name: "Nueva" } });
  assert.deepEqual(resolveRef(index, "workspace", "global:Nueva"), { kind: "broken", create: { scope: "global", name: "Nueva" } });
});

test("labels show the alias or the target", () => {
  assert.equal(refLabel("Deploy|ver esto"), "ver esto");
  assert.equal(refLabel("global:Deploy#Pasos"), "Deploy › Pasos");
  assert.equal(refLabel("#Pasos"), "Pasos");
  assert.ok(sameHeading("A#pasos", " Pasos "));
});

test("context is found only inside an open reference", () => {
  assert.deepEqual(refContext("ver [[Dep", 9), { start: 6, query: "Dep" });
  assert.deepEqual(refContext("a\n[[", 4), { start: 4, query: "" });
  for (const t of ["[[a]] b", "[[a|b", "[[a\nb", "`[[a", "[a"]) assert.equal(refContext(t, t.length), null, t);
});

test("suggestions insert the shortest text that resolves to the target", () => {
  assert.equal(refTo(index, "workspace", { scope: "global", name: "Todo" }), "global:Todo");
  const s = suggestRefs(index, "workspace", "todo").map((x) => x.insert);
  assert.deepEqual(s, ["Todo", "global:Todo"]);
  assert.equal(suggestRefs(index, "workspace", "llav")[0].detail, "global · encrypted");
  assert.deepEqual(suggestRefs(index, "workspace", "request:").map((x) => x.insert), ["request:users/create"]);
  assert.deepEqual(suggestRefs(index, "workspace", "Deploy#ro").map((x) => x.insert), ["Deploy#Rollback"]);
  assert.deepEqual(suggestRefs(index, "workspace", "#in", ["Intro"]).map((x) => x.insert), ["#Intro"]);
});

test("completing a reference closes it once and replaces its target", () => {
  const done = (text) => {
    const caret = text.indexOf("^");
    const t = text.replace("^", "");
    const e = completeRef(t, caret, refContext(t, caret), "Deploy");
    return t.slice(0, e.start) + e.text + t.slice(e.end);
  };
  assert.equal(done("[[De^ x"), "[[Deploy]] x");
  assert.equal(done("[[De^]] x"), "[[Deploy]] x");
  assert.equal(done("[[De^] x"), "[[Deploy]] x");
  assert.equal(done("[[De^loy]] x"), "[[Deploy]] x");
  assert.equal(done("[[De^lo|a b]] x"), "[[Deploy|a b]] x");
  assert.equal(done("[[De^ y [[B]]"), "[[Deploy]] y [[B]]");
});

test("backlinks are grouped by note", () => {
  assert.deepEqual(backlinksOf(index, "workspace", "Deploy"), [{ scope: "workspace", name: "Todo", count: 2 }]);
});

test("review helpers name the agents and hide secrets", () => {
  const pending = {
    created: true,
    changes: 2,
    by: [{ agent: "claude-code", project: "knock" }, { agent: "codex" }],
    last_at: 1,
    upto: 2,
  };
  assert.equal(authorsLabel(pending), "claude-code (knock), codex");
  assert.equal(maskSecrets("a ||x y|| b\n```secret\nl1\nl2\n```\nc"), "a ||••••|| b\n```secret\n••••\n••••\n```\nc");
});
