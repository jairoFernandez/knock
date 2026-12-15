import test from "node:test";
import assert from "node:assert/strict";
import { newHistory, recordEdit, redoEdit, undoEdit } from "../.test-dist/src/textHistory.js";

/** An editor with the caret at the end, where keys arrive every 100 ms. */
function editor(text = "") {
  const h = newHistory(text);
  let now = 0;
  const ed = {
    h,
    text,
    put(next, opts = {}) {
      now += opts.wait ?? 100;
      recordEdit(h, ed.text, next, { caret: next.length, typing: true, ...opts, now });
      ed.text = next;
    },
    type(s, opts) {
      for (const c of s) ed.put(ed.text + c, opts);
    },
    erase(n) {
      for (let i = 0; i < n; i++) ed.put(ed.text.slice(0, -1));
    },
    step(fn) {
      const e = fn(h, ed.text);
      if (e) ed.text = e.value;
      return e ? ed.text : null;
    },
    undo: () => ed.step(undoEdit),
    redo: () => ed.step(redoEdit),
  };
  return ed;
}

test("undo takes back one word at a time", () => {
  const ed = editor();
  ed.type("uno dos\ntres");
  assert.deepEqual([ed.undo(), ed.undo(), ed.undo(), ed.undo(), ed.undo()], ["uno dos\n", "uno dos", "uno ", "", null]);
  assert.deepEqual([ed.redo(), ed.redo(), ed.redo(), ed.redo(), ed.redo()], ["uno ", "uno dos", "uno dos\n", "uno dos\ntres", null]);
});

test("a pause, a paste and erasing are steps of their own", () => {
  const ed = editor();
  ed.type("ab");
  ed.put("abc", { wait: 5000 });
  ed.put("abc pegado", { typing: false });
  ed.type("x");
  ed.erase(3);
  assert.equal(ed.text, "abc pega");
  assert.deepEqual([ed.undo(), ed.undo(), ed.undo(), ed.undo(), ed.undo()], ["abc pegadox", "abc pegado", "abc", "ab", ""]);
});

test("erasing comes back word by word", () => {
  const ed = editor("uno dos");
  ed.erase(7);
  assert.equal(ed.text, "");
  assert.deepEqual([ed.undo(), ed.undo()], ["uno ", "uno dos"]);
});

test("accents written with a dead key belong to their word", () => {
  const ed = editor();
  ed.type("canci");
  ed.put("canci´");
  ed.put("canció");
  ed.type("n");
  assert.equal(ed.undo(), "");
  // As WebKit composes: the mark goes away and the letter arrives apart.
  const wk = editor("di ");
  wk.put("di ´", { composing: true });
  wk.put("di ", { composing: true });
  wk.put("di é", { composing: true });
  wk.type("l");
  assert.equal(wk.undo(), "di ");
  assert.equal(wk.redo(), "di él");
});

test("the caret goes where the change was", () => {
  const h = newHistory("aaa");
  recordEdit(h, "aaa", "aaaa", { caret: 1 });
  assert.deepEqual(undoEdit(h, "aaaa"), { value: "aaa", start: 0, end: 0 });
  assert.deepEqual(redoEdit(h, "aaa"), { value: "aaaa", start: 1, end: 1 });
});

test("a new edit drops what could be redone", () => {
  const ed = editor();
  ed.type("a b");
  ed.undo();
  ed.type("c");
  assert.equal(ed.redo(), null);
  assert.equal(ed.text, "a c");
  assert.equal(ed.undo(), "a ");
});

test("a text changed from outside can't be undone into", () => {
  const ed = editor();
  ed.type("mio");
  assert.equal(undoEdit(ed.h, "otro"), null);
  recordEdit(ed.h, "otro", "otro!", { typing: true });
  assert.equal(undoEdit(ed.h, "otro!").value, "otro");
  assert.equal(undoEdit(ed.h, "otro"), null);
});

test("random edits undo to the start and redo to the end", () => {
  let seed = 7;
  const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const start = "uno dos\n\n- tres";
  const h = newHistory(start);
  let text = start;
  for (let i = 0, now = 0; i < 500; i++) {
    const at = rnd(text.length + 1);
    const cut = rnd(3) ? 0 : rnd(4);
    const add = "ab \n´é".slice(0, rnd(7));
    const next = text.slice(0, at) + add + text.slice(at + cut);
    recordEdit(h, text, next, { caret: rnd(2) ? at + add.length : undefined, typing: !!rnd(4), composing: !rnd(5), now: (now += rnd(1500)) });
    text = next;
  }
  const end = text;
  for (let e = undoEdit(h, text); e; e = undoEdit(h, text)) text = e.value;
  assert.equal(text, start);
  for (let e = redoEdit(h, text); e; e = redoEdit(h, text)) text = e.value;
  assert.equal(text, end);
});
