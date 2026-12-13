import test from "node:test";
import assert from "node:assert/strict";
import {
  filterNotes,
  noteNameFor,
  noteStats,
  relativeTime,
  toggleTask,
  uniqueName,
  validateNoteName,
} from "../.test-dist/src/notesModel.js";

test("validateNoteName accepts normal names and rejects unsafe ones", () => {
  assert.equal(validateNoteName("Notas de día"), null);
  assert.equal(validateNoteName("deploy-checklist_v2"), null);
  for (const bad of ["", "  ", " x", "x ", ".env", "x.", "a/b", "a\\b", "a:b", "a\u0001", "x".repeat(81)]) {
    assert.notEqual(validateNoteName(bad), null, JSON.stringify(bad));
  }
});

test("uniqueName picks the first free suffix, ignoring case", () => {
  assert.equal(uniqueName("Untitled", []), "Untitled");
  assert.equal(uniqueName("Untitled", ["untitled"]), "Untitled 2");
  assert.equal(uniqueName("Untitled", ["Untitled", "Untitled 2"]), "Untitled 3");
});

test("filterNotes matches names case-insensitively", () => {
  const notes = [{ name: "Deploy" }, { name: "ideas" }, { name: "deploy prod" }];
  assert.deepEqual(filterNotes(notes, "DEP").map((n) => n.name), ["Deploy", "deploy prod"]);
  assert.equal(filterNotes(notes, "  ").length, 3);
});

test("toggleTask flips the nth checkbox in document order", () => {
  const src = "# Todo\n- [ ] one\n- [x] two\n* [ ] three";
  assert.equal(toggleTask(src, 0), "# Todo\n- [x] one\n- [x] two\n* [ ] three");
  assert.equal(toggleTask(src, 1), "# Todo\n- [ ] one\n- [ ] two\n* [ ] three");
  assert.equal(toggleTask(src, 2), "# Todo\n- [ ] one\n- [x] two\n* [x] three");
  assert.equal(toggleTask(src, 3), src);
});

test("toggleTask skips fenced code and handles nesting and ordered lists", () => {
  const src = "```md\n- [ ] not a task\n```\n  - [ ] nested\n1. [X] ordered\n> - [ ] quoted";
  assert.equal(toggleTask(src, 0), "```md\n- [ ] not a task\n```\n  - [x] nested\n1. [X] ordered\n> - [ ] quoted");
  assert.equal(toggleTask(src, 1), "```md\n- [ ] not a task\n```\n  - [ ] nested\n1. [ ] ordered\n> - [ ] quoted");
  assert.equal(toggleTask(src, 2), "```md\n- [ ] not a task\n```\n  - [ ] nested\n1. [X] ordered\n> - [x] quoted");
});

test("toggleTask: a ~~~ fence is not closed by ```", () => {
  const src = "~~~\n```\n- [ ] inside\n~~~\n- [ ] outside";
  assert.equal(toggleTask(src, 0), "~~~\n```\n- [ ] inside\n~~~\n- [x] outside");
});

test("toggleTask ignores bracket text that is not a task", () => {
  assert.equal(toggleTask("- [link](x)\n- [ ]tight", 0), "- [link](x)\n- [ ]tight");
});

test("noteStats counts words and lines", () => {
  assert.deepEqual(noteStats(""), { words: 0, lines: 0 });
  assert.deepEqual(noteStats("hola mundo\n\nadios"), { words: 3, lines: 3 });
});

test("relativeTime buckets ages", () => {
  const now = Date.UTC(2026, 10, 26, 12);
  assert.equal(relativeTime(now - 10_000, now), "now");
  assert.equal(relativeTime(now - 5 * 60_000, now), "5m");
  assert.equal(relativeTime(now - 3 * 3_600_000, now), "3h");
  assert.equal(relativeTime(now - 2 * 86_400_000, now), "2d");
  assert.equal(relativeTime(now + 5_000, now), "now");
});

test("listContinuation continues bullets, numbers and tasks", async () => {
  const { listContinuation } = await import("../.test-dist/src/notesModel.js");
  assert.deepEqual(listContinuation("- uno"), { prefix: "- " });
  assert.deepEqual(listContinuation("  * dos"), { prefix: "  * " });
  assert.deepEqual(listContinuation("9. nueve"), { prefix: "10. " });
  assert.deepEqual(listContinuation("1) a"), { prefix: "2) " });
  assert.deepEqual(listContinuation("- [x] hecho"), { prefix: "- [ ] " });
  assert.deepEqual(listContinuation("> - cita"), { prefix: "> - " });
  assert.deepEqual(listContinuation("- "), { clear: true });
  assert.deepEqual(listContinuation("- [ ] "), { clear: true });
  assert.equal(listContinuation("texto"), null);
  assert.equal(listContinuation("-sin espacio"), null);
});

test("filterNotes matches tags when the query starts with #", () => {
  const notes = [{ name: "a", t: ["infra/dns"] }, { name: "b", t: [] }, { name: "C# tips", t: [] }];
  const names = (q) => filterNotes(notes, q, (n) => n.t).map((n) => n.name);
  assert.deepEqual(names("#infra"), ["a"]);
  assert.deepEqual(names("c# t"), ["C# tips"]);
});

test("tags nest under their parents, ignoring case", async () => {
  const { tagMatches, buildTagTree, notesWithTags } = await import("../.test-dist/src/notesModel.js");
  assert.ok(tagMatches("Infra/K8s", "#infra"));
  assert.ok(!tagMatches("infrastructure", "infra"));
  assert.ok(!tagMatches("infra", "infra/k8s"));

  const n = (name, tags, encrypted = false) => ({ scope: "global", name, tags, encrypted });
  const notes = [
    n("Pods", ["infra/k8s", "Infra"]),
    n("DNS", ["infra"]),
    n("Draft", []),
    n("Secret", ["infra"], true),
    n("Ingress", ["infra/K8s", "infra/k8s"]),
  ];
  const tree = buildTagTree(notes);
  assert.deepEqual(tree.map((t) => [t.label, t.path, t.count]), [["infra", "infra", 3]]);
  assert.deepEqual(tree[0].notes.map((x) => x.name), ["DNS", "Pods"]);
  const k8s = tree[0].children[0];
  assert.deepEqual([k8s.path, k8s.count, k8s.notes.map((x) => x.name)], ["infra/k8s", 2, ["Ingress", "Pods"]]);

  assert.deepEqual(notesWithTags(notes, ["infra"]).map((x) => x.name), ["Pods", "DNS", "Secret", "Ingress"]);
  assert.deepEqual(notesWithTags(notes, ["infra", "#infra/k8s"]).map((x) => x.name), ["Pods", "Ingress"]);
  assert.deepEqual(notesWithTags(notes, []).length, 5);
});

test("noteNameFor turns a file name into one the store accepts", () => {
  assert.equal(noteNameFor("Arquitectura hexagonal"), "Arquitectura hexagonal");
  assert.equal(noteNameFor("notes/2026: draft?"), "notes-2026- draft-");
  assert.equal(noteNameFor(".env"), "env");
  assert.equal(noteNameFor("release."), "release");
  assert.equal(noteNameFor("   "), "Untitled");
  assert.equal(noteNameFor("a\u0001b"), "a b");
  assert.equal(validateNoteName(noteNameFor("x".repeat(200))), null);
});
