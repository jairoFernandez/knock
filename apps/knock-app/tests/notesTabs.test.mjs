import test from "node:test";
import assert from "node:assert/strict";
import {
  NO_TABS,
  activateTab,
  canStep,
  closeTab,
  currentNote,
  cycleTab,
  openInNewTab,
  openNote,
  parseTabs,
  removeNotes,
  renameNote,
  stepNote,
  visit,
} from "../.test-dist/src/notesTabs.js";

const g = (name) => ({ scope: "global", name });
const name = (s) => currentNote(s)?.name ?? null;
const opened = (...names) => names.reduce((s, n) => visit(s, g(n)), NO_TABS);

test("back and forward go through the notes visited", () => {
  let s = opened("a", "b", "c");
  assert.equal(s.tabs.length, 1);
  assert.equal(canStep(s, 1), false);
  s = stepNote(stepNote(s, -1), -1);
  assert.equal(name(s), "a");
  assert.equal(stepNote(s, -1), s);
  assert.equal(name(stepNote(s, 1)), "b");
  // Going elsewhere from the middle drops what was ahead.
  s = visit(stepNote(s, 1), g("d"));
  assert.equal(canStep(s, 1), false);
  assert.equal(name(stepNote(s, -1)), "b");
  assert.equal(visit(s, g("d")), s);
});

test("each tab has its own notes", () => {
  let s = openInNewTab(opened("a", "b"), g("c"));
  assert.equal(name(s), "c");
  assert.equal(canStep(s, -1), false);
  s = openNote(s, g("b"));
  assert.equal(s.tabs.length, 2);
  assert.equal(name(stepNote(s, -1)), "a");
  assert.equal(name(cycleTab(s, 1)), "c");
  assert.equal(name(cycleTab(s, -1)), "c");
  // a is behind b, not on screen: it opens here.
  assert.equal(name(openNote(activateTab(s, 2), g("a"))), "a");
});

test("an empty tab is reused and takes the next note", () => {
  let s = openInNewTab(opened("a"), null);
  assert.equal(name(s), null);
  assert.equal(openInNewTab(activateTab(s, 1), null).tabs.length, 2);
  s = visit(s, g("b"));
  assert.equal(s.tabs.length, 2);
  assert.equal(canStep(s, -1), false);
});

test("closing a tab shows its neighbour", () => {
  let s = openInNewTab(openInNewTab(opened("a"), g("b")), g("c"));
  assert.equal(name(closeTab(s, 3)), "b");
  assert.equal(name(closeTab(activateTab(s, 1), 1)), "b");
  assert.equal(name(closeTab(s, 1)), "c");
  s = closeTab(closeTab(closeTab(s, 1), 2), 3);
  assert.deepEqual(s, NO_TABS);
});

test("removed notes leave the history, renamed ones stay in it", () => {
  const is = (n) => (x) => x.name === n;
  let s = removeNotes(opened("a", "b", "a", "c"), is("b"));
  assert.deepEqual(s.tabs[0].entries.map((n) => n.name), ["a", "c"]);
  assert.equal(name(s), "c");
  s = removeNotes(s, is("c"));
  assert.equal(name(s), "a");
  assert.deepEqual(removeNotes(s, is("a")), NO_TABS);
  assert.equal(name(removeNotes(stepNote(opened("a", "b"), -1), is("a"))), "b");
  assert.equal(name(stepNote(renameNote(opened("a", "b"), g("a"), g("z")), -1)), "z");
});

test("stored tabs come back, and garbage does not", () => {
  const s = openInNewTab(opened("a", "b"), g("c"));
  assert.deepEqual(parseTabs(JSON.stringify(s)), s);
  assert.equal(parseTabs(JSON.stringify(openInNewTab(s, null))).tabs.length, 2);
  for (const bad of [null, "", "{}", "[]", '{"tabs":[{"id":1,"entries":[{}],"at":0}]}', '{"tabs":[{"id":1,"entries":[],"at":0}]}']) {
    assert.deepEqual(parseTabs(bad), NO_TABS);
  }
});
