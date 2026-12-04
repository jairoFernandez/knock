import test from "node:test";
import assert from "node:assert/strict";
import { markdownToHtml, highlightCode } from "../.test-dist/src/notesMarkdown.js";

test("fenced code is highlighted by language and gets a copy button", () => {
  const html = markdownToHtml("```js\nconst a = 1;\n```");
  assert.match(html, /class="hljs language-js"/);
  assert.match(html, /<span class="hljs-keyword">const<\/span>/);
  assert.match(html, /data-code-action="copy"/);
  assert.match(markdownToHtml("```sh\necho hi | grep h\n```"), /hljs-built_in|hljs-keyword/);
});

test("unknown or missing language is escaped plain text", () => {
  const html = markdownToHtml("```nope\n<script>x</script>\n```");
  assert.match(html, /&lt;script&gt;x&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<script>/);
  assert.equal(highlightCode("a<b", ""), "a&lt;b");
});

test("language label cannot inject markup", () => {
  const html = markdownToHtml('```js"><img src=x onerror=alert(1)>\nx\n```');
  assert.doesNotMatch(html, /<img/);
});

test("inline ||secret|| renders masked with the escaped value hidden", () => {
  const html = markdownToHtml("key: ||sk-<live>-123|| ok");
  assert.match(html, /class="note-secret"/);
  assert.match(html, /note-secret-mask">••••••••</);
  assert.match(html, /note-secret-value">sk-&lt;live&gt;-123</);
  assert.match(html, /data-secret-action="copy"/);
  assert.match(html, / ok/);
});

test("secret syntax is literal inside code spans and needs closing pipes", () => {
  assert.doesNotMatch(markdownToHtml("`a ||b|| c`"), /note-secret/);
  assert.doesNotMatch(markdownToHtml("a || b"), /note-secret/);
});

test("```secret blocks are masked and keep their lines", () => {
  const html = markdownToHtml("```secret\nUSER=a\nPASS=<b>\n```");
  assert.match(html, /note-secret note-secret-block/);
  assert.match(html, /2 lines/);
  assert.match(html, /PASS=&lt;b&gt;/);
  assert.doesNotMatch(html, /class="hljs/);
});

test("[[references]] become links, marked when broken", () => {
  const resolve = (inner) => (inner === "Nope" ? "broken" : "note");
  const html = markdownToHtml("[[A|see <b>]] ![[B]] [[Nope]] `[[C]]` ||[[D]]||", resolve);
  assert.match(html, /<a href="#" class="note-ref note" data-note-ref="A\|see &lt;b&gt;">see &lt;b&gt;<\/a>/);
  assert.match(html, /data-note-ref="B"/);
  assert.match(html, /class="note-ref broken" data-note-ref="Nope"/);
  assert.match(html, /<code>\[\[C\]\]<\/code>/);
  assert.doesNotMatch(html, /data-note-ref="D"/);
});

test("references work in tables and without a resolver", () => {
  const html = markdownToHtml("| a |\n|---|\n| [[A\\|x]] |");
  assert.match(html, /data-note-ref="A\|x">x</);
});

test("remote images become links; data images stay", () => {
  const html = markdownToHtml('![a "b"](https://e.com/x.png?q=1) ![](http://e.com/y.png) ![d](data:image/png;base64,AA)');
  assert.match(html, /<a href="https:\/\/e\.com\/x\.png\?q=1" class="note-remote-image">a &quot;b&quot;<\/a>/);
  assert.match(html, /class="note-remote-image">http:\/\/e\.com\/y\.png<\/a>/);
  assert.match(html, /<img src="data:image\/png;base64,AA" alt="d">/);
  assert.equal(html.match(/<img/g).length, 1);
});

test("#tags become links, like the ones the index finds", () => {
  const html = markdownToHtml("# Title\n\n#infra text #a/b/ #123 x#no `#code` https://x.io/#frag [[N#h]] (#diseño-2) &#39;");
  assert.match(html, /<h1[^>]*>Title<\/h1>/);
  const tags = [...html.matchAll(/data-note-tag="([^"]+)">#([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(tags, ["infra", "a/b", "diseño-2"]);
  assert.match(html, /<code>#code<\/code>/);
  assert.match(html, /data-note-ref="N#h"/);
});

test("attachment images use the resolver; width from alt", () => {
  const md = "![Shot|300](attachments/shot-1.png) ![x](./attachments/gone.png) ![y](attachments/wait.png)";
  const html = markdownToHtml(md, undefined, (p) => (p === "attachments/shot-1.png" ? "blob:k/1" : p.includes("gone") ? "" : null));
  assert.match(html, /<img src="blob:k\/1" alt="Shot" title="attachments\/shot-1\.png" width="300">/);
  assert.match(html, /class="note-image-placeholder missing" title="attachments\/gone\.png">x</);
  assert.match(html, /class="note-image-placeholder loading"/);
});
