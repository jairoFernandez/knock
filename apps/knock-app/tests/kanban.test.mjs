import test from "node:test";
import assert from "node:assert/strict";
import { parseKanban, moveKanbanCard, kanbanSignature } from "../.test-dist/src/kanban.js";
import { markdownToHtml } from "../.test-dist/src/notesMarkdown.js";

const BOARD = `## To do
- Write spec
  - needs review
- [ ] Draft API
## Doing
- Build it
## Done
- [x] Ship v1`;

test("parseKanban: columns, cards, done and detail lines", () => {
  const cols = parseKanban(BOARD);
  assert.deepEqual(cols.map((c) => c.title), ["To do", "Doing", "Done"]);
  assert.deepEqual(cols[0].cards.map((c) => c.text), ["Write spec", "Draft API"]);
  assert.deepEqual(cols[0].cards[0].detail, ["needs review"]);
  assert.equal(cols[2].cards[0].done, true);
  assert.equal(cols[0].cards[1].done, false);
});

test("parseKanban: `Title:` columns and cards before any heading", () => {
  const cols = parseKanban("- loose\nBacklog:\n* a\n1. b");
  assert.deepEqual(cols.map((c) => c.title), ["", "Backlog"]);
  assert.deepEqual(cols[1].cards.map((c) => c.text), ["a", "b"]);
});

test("moveKanbanCard moves a card (with its detail) to the end of the next column", () => {
  const note = "Intro\n\n```kanban\n" + BOARD + "\n```\n\nAfter";
  const sig = kanbanSignature(BOARD);
  const next = moveKanbanCard(note, sig, 0, 0, 1);
  assert.equal(
    next,
    "Intro\n\n```kanban\n## To do\n- [ ] Draft API\n## Doing\n- Build it\n- Write spec\n  - needs review\n## Done\n- [x] Ship v1\n```\n\nAfter",
  );
  // back again
  const back = moveKanbanCard(next, kanbanSignature(next.split("```kanban\n")[1].split("\n```")[0]), 1, 1, -1);
  assert.match(back, /## To do\n- \[ \] Draft API\n- Write spec\n {2}- needs review\n## Doing\n- Build it\n## Done/);
});

test("moveKanbanCard into an empty column and at the edges", () => {
  const board = "## A\n- x\n## B\n## C\n- y";
  const note = "```kanban\n" + board + "\n```";
  const sig = kanbanSignature(board);
  assert.equal(moveKanbanCard(note, sig, 0, 0, 1), "```kanban\n## A\n## B\n- x\n## C\n- y\n```");
  assert.equal(moveKanbanCard(note, sig, 0, 0, -1), note);
  assert.equal(moveKanbanCard(note, sig, 2, 0, 1), note);
  assert.equal(moveKanbanCard(note, "nope", 0, 0, 1), note);
  assert.equal(moveKanbanCard(note, sig, 0, 5, 1), note);
});

test("moveKanbanCard finds the board by content, not by position", () => {
  const a = "## A\n- one\n## B";
  const b = "## X\n- two\n## Y";
  const note = "```kanban\n" + a + "\n```\n\n```kanban\n" + b + "\n```";
  const out = moveKanbanCard(note, kanbanSignature(b), 0, 0, 1);
  assert.equal(out, "```kanban\n" + a + "\n```\n\n```kanban\n## X\n## Y\n- two\n```");
});

test("```kanban renders a board with move buttons and inline markdown", () => {
  const html = markdownToHtml("```kanban\n## Todo\n- **x** [[Some note]]\n## Done\n- [x] ok\n```");
  assert.match(html, /class="note-code note-kanban" data-kanban="[0-9a-z]+"/);
  assert.equal((html.match(/class="kb-col"/g) ?? []).length, 2);
  assert.match(html, /data-kanban-move="1"/);
  assert.match(html, /data-kanban-move="-1"/);
  assert.match(html, /kb-card done/);
  assert.match(html, /<strong>x<\/strong>/);
  assert.match(html, /data-note-ref="Some note"/);
  // the first column has no "move left" and the last no "move right"
  assert.equal((html.match(/data-kanban-move/g) ?? []).length, 2);
});
