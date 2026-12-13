import test from "node:test";
import assert from "node:assert/strict";

import {
  MIN_ANSWER_CHARS,
  countWords,
  draftKey,
  readyToGrade,
  scoreBand,
} from "../.test-dist/src/training/designAnswer.js";

import {
  caretAt,
  displayChar,
  expectedChar,
  judge,
  progress,
  syncedOffset,
  whitespaceRun,
} from "../.test-dist/src/training/typingTarget.js";
import {
  activeDelta,
  emptyMetrics,
  formatAccuracy,
  formatDuration,
  IDLE_CUTOFF_MS,
  markPassed,
  recordBlocked,
  recordError,
  recordHint,
  recordTyped,
} from "../.test-dist/src/training/metrics.js";
import {
  accept,
  IDLE_MS,
  isRedundant,
  isStale,
  MIN_PREFIX,
  shouldSuggest,
} from "../.test-dist/src/training/suggestion.js";

// -------- the typing guard --------

test("the correct character advances by one", () => {
  const v = judge("abc", 0, "a");
  assert.deepEqual(v, { kind: "accept", insert: "a", advance: 1 });
});

test("a wrong character is refused and counted against accuracy", () => {
  const v = judge("abc", 0, "x");
  assert.deepEqual(v, { kind: "reject", expected: "a", accuracy: true });
});

test("a newline keystroke swallows the indentation that follows it", () => {
  const solution = "if (x) {\n    return 1;\n}";
  const offset = solution.indexOf("\n");
  const v = judge(solution, offset, "\n");
  assert.equal(v.kind, "accept");
  assert.equal(v.insert, "\n    ", "Enter produces the indent in a real editor");
  assert.equal(v.advance, 5);
});

test("any whitespace satisfies a whitespace run", () => {
  // Pressing Enter where a space was expected is still progress: failing it
  // would be failing people for the editor's own indentation.
  assert.equal(judge("a b", 1, "\n").kind, "accept");
  assert.equal(judge("a b", 1, "\t").kind, "accept");
  // But whitespace where a real character is expected is a mistake.
  assert.equal(judge("ab", 1, " ").kind, "reject");
});

test("a run of spaces mid-line is consumed in one keystroke", () => {
  assert.equal(whitespaceRun("a    b", 1), 4);
  // A newline run stops at the next non-indent character.
  assert.equal(whitespaceRun("a\n  \n b", 1), 3);
  assert.equal(whitespaceRun("ab", 1), 1, "never zero, or the caret sticks");
  assert.equal(whitespaceRun("ab", 9), 0, "past the end there is nothing to take");
});

test("typing past the end of the target reports completion", () => {
  assert.deepEqual(judge("ab", 2, "c"), { kind: "complete" });
  assert.equal(expectedChar("ab", 2), null);
  assert.equal(expectedChar("ab", 0), "a");
});

test("an empty keystroke is ignored rather than judged", () => {
  assert.deepEqual(judge("ab", 0, ""), { kind: "ignore" });
});

test("the offset is re-derived from whatever survived a delete", () => {
  const solution = "const x = 1;";
  assert.equal(syncedOffset(solution, "const x"), 7);
  assert.equal(syncedOffset(solution, ""), 0);
  // Text that stopped matching truncates back to the last good character,
  // which is what makes a mangled buffer recoverable instead of stuck.
  assert.equal(syncedOffset(solution, "const y = 1;"), 6);
  assert.equal(syncedOffset(solution, `${solution} and more`), solution.length);
});

test("the caret maps an offset to a line and column", () => {
  assert.deepEqual(caretAt("ab\ncd", 0), { line: 0, column: 0 });
  assert.deepEqual(caretAt("ab\ncd", 2), { line: 0, column: 2 });
  assert.deepEqual(caretAt("ab\ncd", 4), { line: 1, column: 1 });
});

test("progress is measured in characters and bounded", () => {
  assert.equal(progress("abcd", 1), 0.25);
  assert.equal(progress("abcd", 99), 1);
  assert.equal(progress("", 0), 1, "an empty target is already done");
});

test("whitespace keystrokes get a printable name", () => {
  assert.equal(displayChar("\n"), "⏎");
  assert.equal(displayChar("\t"), "⇥");
  assert.equal(displayChar(" "), "␣");
  assert.equal(displayChar("x"), "x");
});

// -------- the metrics --------

test("a fresh session has perfect accuracy and no speed", () => {
  const m = emptyMetrics();
  assert.equal(m.accuracy, 1);
  assert.equal(m.wpm, 0);
  assert.equal(m.passed, false);
});

test("wpm is five characters to a word over active time only", () => {
  // 50 characters in 30s of typing = 10 words in half a minute = 20 wpm.
  const m = recordTyped(emptyMetrics(), 50, 30_000);
  assert.equal(m.wpm, 20);
  assert.equal(m.typedChars, 50);
});

test("a pause longer than the cutoff adds no typing time", () => {
  assert.equal(activeDelta(1000, 1000 + IDLE_CUTOFF_MS), IDLE_CUTOFF_MS);
  assert.equal(activeDelta(1000, 1000 + IDLE_CUTOFF_MS + 1), 0);
  assert.equal(activeDelta(null, 5000), 0, "the first keystroke has no predecessor");
  assert.equal(activeDelta(5000, 4000), 0, "a clock that went backwards adds nothing");
});

test("accuracy is correct keystrokes over attempts", () => {
  let m = recordTyped(emptyMetrics(), 9, 1000);
  m = recordError(m, 100);
  assert.equal(m.accuracy, 0.9);
  assert.equal(m.errors, 1);
  assert.equal(m.blocked, 1, "a mistake is also a refused keystroke");
});

test("a blocked paste does not count against accuracy", () => {
  let m = recordTyped(emptyMetrics(), 10, 1000);
  m = recordBlocked(m);
  assert.equal(m.accuracy, 1, "reaching for the clipboard is not mistyping");
  assert.equal(m.blocked, 1);
});

test("hints are counted, and passing is recorded once", () => {
  let m = recordHint(emptyMetrics());
  assert.equal(m.hintsUsed, 1);
  m = markPassed(m);
  assert.equal(m.passed, true);
});

test("the counters are never mutated in place", () => {
  const before = emptyMetrics();
  const after = recordTyped(before, 5, 1000);
  assert.equal(before.typedChars, 0);
  assert.equal(after.typedChars, 5);
});

test("the readouts are human", () => {
  assert.equal(formatAccuracy(0.9235), "92%");
  assert.equal(formatDuration(0), "0:00");
  assert.equal(formatDuration(65_000), "1:05");
  assert.equal(formatDuration(-5), "0:00");
});

// -------- highlighting, cut at the caret --------

import {
  highlight,
  hljsLanguage,
  splitHighlighted,
  textLength,
} from "../.test-dist/src/training/highlight.js";

/** The plain text a fragment of highlighted HTML stands for. */
function plain(html) {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&amp;/g, "&");
}

/** Every `<span>` opened in `html` is closed in it. */
function balanced(html) {
  let depth = 0;
  for (const tag of html.match(/<\/?[^>]+>/g) ?? []) {
    depth += tag.startsWith("</") ? -1 : 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

test("our language ids are highlight.js language ids", () => {
  assert.equal(hljsLanguage("typescript"), "typescript");
  assert.equal(hljsLanguage("py"), "python");
  assert.equal(hljsLanguage("JS"), "javascript");
  assert.equal(hljsLanguage("whatever"), "whatever");
});

test("highlighting marks up the code and keeps its text", () => {
  const code = "const x = 1;\n";
  const html = highlight(code, "typescript");
  assert.match(html, /hljs-keyword/);
  assert.equal(plain(html), code);
  assert.equal(textLength(html), code.length);
});

test("an unknown language is escaped, not dropped", () => {
  const html = highlight("a < b && c", "klingon");
  assert.equal(plain(html), "a < b && c");
  assert.doesNotMatch(html, /<span/);
});

test("every cut leaves two balanced halves whose text is the original", () => {
  const code = [
    "export function twoSum(nums: number[], target: number): number[] {",
    "  const seen = new Map<number, number>();",
    "  // a < b && c",
    '  const s = "it\'s here";',
    "  return [];",
    "}",
  ].join("\n");
  const html = highlight(code, "typescript");
  assert.equal(textLength(html), code.length);

  for (let offset = 0; offset <= code.length; offset++) {
    const [head, tail] = splitHighlighted(html, offset);
    assert.ok(balanced(head), `head unbalanced at ${offset}`);
    assert.ok(balanced(tail), `tail unbalanced at ${offset}`);
    assert.equal(plain(head), code.slice(0, offset), `head text at ${offset}`);
    assert.equal(plain(tail), code.slice(offset), `tail text at ${offset}`);
  }
});

test("a cut inside a highlighted token keeps the colour on both sides", () => {
  const html = highlight("const x = 1;", "typescript");
  // "con|st" — inside the keyword.
  const [head, tail] = splitHighlighted(html, 3);
  assert.match(head, /hljs-keyword/);
  assert.match(tail, /hljs-keyword/);
  assert.equal(plain(head), "con");
});

test("an entity is one character and is never split down the middle", () => {
  const code = "a < b";
  const html = highlight(code, "typescript");
  assert.ok(html.includes("&lt;"), "the renderer escapes it");
  const [head, tail] = splitHighlighted(html, 3);
  assert.equal(plain(head), "a <");
  assert.equal(plain(tail), " b");
  assert.ok(!head.includes("&lt") || head.includes("&lt;"), "no half entity");
});

test("the ends of the range are the whole code and nothing", () => {
  const html = highlight("const x = 1;", "typescript");
  assert.deepEqual(splitHighlighted(html, 0), ["", html]);
  const [head, tail] = splitHighlighted(html, 999);
  assert.equal(plain(head), "const x = 1;");
  assert.equal(tail, "");
  assert.ok(balanced(head));
});

test("plain text with no markup still cuts", () => {
  const [head, tail] = splitHighlighted("abcdef", 2);
  assert.deepEqual([head, tail], ["ab", "cdef"]);
});

test("test runs are counted and a pass is not taken back", async () => {
  const { recordTestRun } = await import("../.test-dist/src/training/metrics.js");
  let m = recordTestRun(emptyMetrics(), false);
  assert.equal(m.testRuns, 1);
  assert.equal(m.passed, false);
  m = recordTestRun(m, true);
  assert.equal(m.testRuns, 2);
  assert.equal(m.passed, true);
  // Breaking it again afterwards is experimentation, not an unsolve.
  m = recordTestRun(m, false);
  assert.equal(m.passed, true);
  assert.equal(m.testRuns, 3);
});

// -------- assisted mode's suggestions --------

test("a suggestion is only asked for in assisted mode", () => {
  for (const mode of ["typing-target", "tdd", "blind"]) {
    assert.equal(shouldSuggest(mode, "const x = 1", 11), false, mode);
  }
  assert.equal(shouldSuggest("assisted", "const x = 1", 11), true);
});

test("nothing is asked for from a line with nothing on it", () => {
  assert.equal(shouldSuggest("assisted", "", 0), false);
  assert.equal(shouldSuggest("assisted", "a", 1), false);
  assert.equal(shouldSuggest("assisted", "const x = 1\n  ", 14), false);
  // Exactly the minimum is enough.
  const line = "x".repeat(MIN_PREFIX);
  assert.equal(shouldSuggest("assisted", line, line.length), true);
});

test("the caret has to be at the end, where the ghost can be drawn truthfully", () => {
  const code = "function f() {\n  const seen = new Map()";
  assert.equal(shouldSuggest("assisted", code, code.length), true);
  assert.equal(shouldSuggest("assisted", code, 5), false);
  // A line holding nothing but a closing brace is not worth a request.
  assert.equal(shouldSuggest("assisted", "function f() {\n  return 1;\n}", 28), false);
});

test("a reply about text that has since changed is stale", () => {
  assert.equal(isStale("const x = ", "const x = "), false);
  assert.equal(isStale("const x = ", "const x = 1"), true);
});

test("what is already on the line is not offered again", () => {
  assert.equal(isRedundant("  return map.get(x);", "return map.get(x);"), true);
  assert.equal(isRedundant("  return ", "   "), true);
  assert.equal(isRedundant("  return ", "map.get(x);"), false);
});

test("accepting a suggestion completes the line and moves the caret past it", () => {
  const { next, caret } = accept("  return", " map.get(x);");
  assert.equal(next, "  return map.get(x);\n");
  assert.equal(caret, next.length);
});

test("the idle delay is long enough not to race fluent typing", () => {
  assert.ok(IDLE_MS >= 500);
});

// Design practice: the few decisions the answer editor makes on its own.

test("words are counted the way a person counts them", () => {
  assert.equal(countWords(""), 0);
  assert.equal(countWords("   \n  "), 0);
  assert.equal(countWords("one"), 1);
  assert.equal(countWords("  two  words \n with   odd spacing "), 5);
});

test("an answer too short to judge is not sent to the grader", () => {
  assert.equal(readyToGrade("use a queue"), false);
  assert.equal(readyToGrade(" ".repeat(200)), false);
  assert.equal(
    readyToGrade("Shard by conversation id so one conversation's writes stay on one shard."),
    true,
  );
  // The floor matches the core's, so the button and the command agree.
  assert.equal(MIN_ANSWER_CHARS, 40);
});

test("the score bands line up with the colours the rubric uses", () => {
  assert.equal(scoreBand(0), "weak");
  assert.equal(scoreBand(54), "weak");
  assert.equal(scoreBand(55), "fair");
  assert.equal(scoreBand(79), "fair");
  assert.equal(scoreBand(80), "strong");
  assert.equal(scoreBand(100), "strong");
});

test("each brief keeps its own draft", () => {
  assert.notEqual(draftKey("link-shortener"), draftKey("rate-limiter"));
  assert.ok(draftKey("link-shortener").includes("link-shortener"));
});
