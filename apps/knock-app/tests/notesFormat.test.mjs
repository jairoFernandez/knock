import test from "node:test";
import assert from "node:assert/strict";
import {
  attachmentsIn,
  cycleHeading,
  imageMarkdown,
  insertBlock,
  insertLink,
  newTable,
  paragraphAt,
  splitRow,
  tableKey,
  toggleLinePrefix,
  toggleWrap,
} from "../.test-dist/src/notesFormat.js";

const sel = (e) => e.value.slice(e.start, e.end);

test("wrap toggles markers around the selection", () => {
  const on = toggleWrap("a word b", 2, 6, "**");
  assert.equal(on.value, "a **word** b");
  assert.equal(sel(on), "word");
  assert.equal(toggleWrap(on.value, on.start, on.end, "**").value, "a word b");
  assert.equal(toggleWrap("a **word** b", 2, 10, "**").value, "a word b");
  const empty = toggleWrap("ab", 1, 1, "`");
  assert.equal(empty.value, "a``b");
  assert.equal(empty.start, 2);
});

test("line prefixes add, switch and remove list markers", () => {
  const bullets = toggleLinePrefix("one\ntwo", 0, 7, () => "- ", /^(\s*)- (?!\[)/);
  assert.equal(bullets.value, "- one\n- two");
  const numbered = toggleLinePrefix(bullets.value, 0, bullets.value.length, (i) => `${i + 1}. `, /^(\s*)\d+[.)] /);
  assert.equal(numbered.value, "1. one\n2. two");
  const off = toggleLinePrefix(numbered.value, 0, numbered.value.length, (i) => `${i + 1}. `, /^(\s*)\d+[.)] /);
  assert.equal(off.value, "one\ntwo");
  const caret = toggleLinePrefix("x\ntask", 4, 4, () => "- [ ] ", /^(\s*)[-*+] \[[ xX]\] /);
  assert.equal(caret.value, "x\n- [ ] task");
  assert.equal(caret.start, 10);
});

test("headings cycle and links select what is left to write", () => {
  let e = cycleHeading("Title", 2);
  assert.equal(e.value, "# Title");
  e = cycleHeading(e.value, e.start);
  assert.equal(e.value, "## Title");
  assert.equal(cycleHeading("### T", 3).value, "T");
  const link = insertLink("see docs", 4, 8);
  assert.equal(link.value, "see [docs](url)");
  assert.equal(sel(link), "url");
  assert.equal(insertLink("https://x.io", 0, 12).value, "[](https://x.io)");
});

test("blocks go on their own lines", () => {
  const e = insertBlock("intro text", 5, "| a |", [2, 3]);
  assert.equal(e.value, "intro text\n\n| a |");
  assert.equal(sel(e), "a");
  assert.equal(insertBlock("", 0, "X").value, "X");
  assert.equal(insertBlock("a\n\nb", 2, "X").value, "a\n\nX\nb");
});

test("a new table is aligned with its first header selected", () => {
  const { text, select } = newTable(["Name", "Value"], 1);
  assert.equal(text, "| Name | Value |\n| ---- | ----- |\n|      |       |");
  assert.equal(text.slice(...select), "Name");
  assert.deepEqual(splitRow("| a \\| b | c |"), ["a \\| b", "c"]);
});

test("tab walks the cells, realigning and adding rows", () => {
  const doc = "before\n| a | b |\n|---|:-:|\n| long cell | x |\nafter";
  const inA = doc.indexOf("a |");
  let e = tableKey(doc, inA, "next");
  assert.equal(e.value, "before\n| a         | b   |\n| --------- | :-: |\n| long cell | x   |\nafter");
  assert.equal(sel(e), "b");
  e = tableKey(e.value, e.start, "next");
  assert.equal(sel(e), "long cell");
  e = tableKey(e.value, e.end, "next");
  e = tableKey(e.value, e.end, "next");
  assert.ok(e.value.includes("| long cell | x   |\n|           |     |\nafter"));
  const back = tableKey(e.value, e.start, "prev");
  assert.equal(sel(back), "x");
  assert.equal(tableKey("no table", 2, "next"), null);
});

test("enter adds a row below; on an empty last row it leaves the table", () => {
  const doc = "| h |\n| - |\n| v |";
  let e = tableKey(doc, 2, "newRow");
  assert.equal(e.value, "| h   |\n| --- |\n|     |\n| v   |");
  e = tableKey(e.value, e.value.length, "newRow");
  assert.equal(e.value, "| h   |\n| --- |\n|     |\n| v   |\n|     |");
  e = tableKey(e.value, e.value.length - 2, "newRow");
  assert.equal(e.value, "| h   |\n| --- |\n|     |\n| v   |\n");
  assert.equal(e.start, e.value.length);
});

test("attachments are found once; image markdown escapes awkward paths", () => {
  const md = "![a](attachments/x.png) ![b](./attachments/x.png) ![c](https://e/y.png) ![d](<attachments/my shot.png>)";
  assert.deepEqual(attachmentsIn(md), ["attachments/x.png", "attachments/my shot.png"]);
  assert.equal(imageMarkdown("attachments/s-1.png", "Screen Shot.png"), "![Screen Shot](attachments/s-1.png)");
  assert.equal(imageMarkdown("attachments/a b.png", "a b.png"), "![a b](<attachments/a b.png>)");
});

test("the paragraph at the caret spans its lines", () => {
  const text = "# Title\nfirst line\nsecond line\n\n- one\n  more\n- two\n| a | b |\n";
  const at = (word) => text.slice(...paragraphAt(text, text.indexOf(word)));
  assert.equal(at("Title"), "# Title");
  assert.equal(at("first"), "first line\nsecond line");
  assert.equal(at("second"), "first line\nsecond line");
  assert.equal(at("one"), "- one\n  more");
  assert.equal(at("more"), "- one\n  more");
  assert.equal(at("two"), "- two");
  assert.equal(at("| a"), "| a | b |");
  assert.deepEqual(paragraphAt("\nx", 0), [0, 0]);
  assert.deepEqual(paragraphAt("", 0), [0, 0]);
  assert.deepEqual(paragraphAt("x", 1), [0, 1]);
});
