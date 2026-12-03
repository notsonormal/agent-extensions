// node --test herdr-app/mods/annotate/test/blocks.test.js
import assert from "node:assert/strict";
import test from "node:test";

import { plain, sourceSpan, splitBlocks } from "../blocks.js";

const reply = [
  "## Question 1",
  "",
  "Which login page?",
  "",
  "- **A.** The old one",
  "  - keeps `legacy` auth",
  "- **B.** The new one",
  "",
  "```sh",
  "npm test",
  "",
  "npm run build",
  "```",
  "",
  "| a | b |",
  "|---|---|",
  "",
  "> quoted",
  "",
  "---",
].join("\n");

test("a reply splits into headings, paragraphs, each list item, code, tables, quotes and rules", () => {
  const blocks = splitBlocks(reply);
  assert.deepEqual(
    blocks.map((b) => [b.kind, b.indent, b.text.split("\n")[0]]),
    [
      ["heading", 0, "## Question 1"],
      ["para", 0, "Which login page?"],
      ["item", 0, "- **A.** The old one"],
      ["item", 1, "- keeps `legacy` auth"],
      ["item", 0, "- **B.** The new one"],
      ["code", 0, "```sh"],
      ["table", 0, "| a | b |"],
      ["quote", 0, "> quoted"],
      ["rule", 0, "---"],
    ],
  );
  // A blank line inside a fence stays in the one code block.
  assert.equal(blocks[5].text.split("\n").length, 5);
});

test("a whole block is quoted verbatim with its 1-based lines", () => {
  const blocks = splitBlocks(reply);
  const nested = sourceSpan(reply, blocks[3], null);
  assert.equal(nested.quote, "- keeps `legacy` auth");
  assert.deepEqual([nested.first, nested.last], [6, 6]);
  const code = sourceSpan(reply, blocks[5], null);
  assert.equal(code.quote, "```sh\nnpm test\n\nnpm run build\n```");
  assert.deepEqual([code.first, code.last], [9, 13]);
});

test("a selection is quoted from the reply, with the lines of its first and last character", () => {
  const blocks = splitBlocks(reply);
  const code = blocks[5];
  const start = code.text.indexOf("test");
  const end = code.text.indexOf("build") + "build".length;
  const span = sourceSpan(reply, code, { start, end });
  assert.equal(span.quote, "test\n\nnpm run build");
  assert.deepEqual([span.first, span.last], [10, 12]);
});

test("Windows line ends give the same blocks and quotes", () => {
  const crlf = reply.replace(/\n/g, "\r\n");
  const blocks = splitBlocks(crlf);
  assert.equal(blocks.length, 9);
  assert.equal(sourceSpan(crlf, blocks[2], null).quote, "- **A.** The old one");
});

test("plain removes Markdown markers", () => {
  assert.equal(plain("- **A.** The `old` one"), "A. The old one");
  assert.equal(plain("## Title"), "Title");
});
