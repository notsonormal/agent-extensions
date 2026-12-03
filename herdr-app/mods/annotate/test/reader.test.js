// node --test herdr-app/mods/annotate/test/reader.test.js
import assert from "node:assert/strict";
import test from "node:test";

import { readReplies } from "../reader.js";

const text = (t) => [{ type: "text", text: t }];
const entry = (id, parentId, role, content, extra = {}) =>
  JSON.stringify({ type: "message", id, parentId, timestamp: "2026-12-03T10:00:00.000Z", message: { role, content }, ...extra });

// u1 → a1 → u2 → a2   (branch 1)
//        ↘ u3 → a3     (branch 2, written last: /tree back to a1, then a new prompt)
const session = [
  JSON.stringify({ type: "session", id: "hdr" }),
  entry("u1", null, "user", text("first question")),
  entry("a1", "u1", "assistant", text("answer one")),
  entry("u2", "a1", "user", text("second question")),
  entry("a2", "u2", "assistant", text("answer two")),
  JSON.stringify({ type: "session_info", id: "i1", parentId: "a2", name: "my session" }),
  entry("u3", "a1", "user", text("other question")),
  entry("a3", "u3", "assistant", [{ type: "thinking", thinking: "hmm" }, ...text("answer three")]),
].join("\n");

const ids = (r) => r.replies.map((x) => x.id);

test("without a record leaf, the newest entry's branch is read, newest first", () => {
  const r = readReplies(session, undefined, undefined, 25);
  assert.deepEqual(ids(r), ["a3", "a1"]);
  assert.equal(r.replies[0].text, "answer three"); // thinking blocks are left out
  assert.equal(r.name, "my session");
  assert.equal(r.beforeFirst, false);
});

test("after a /tree move, the branch starts at the leaf while the newest entry is still the tip", () => {
  assert.deepEqual(ids(readReplies(session, "a2", "a3", 25)), ["a2", "a1"]);
});

test("once pi appended after the move, the newest entry's branch is read again", () => {
  assert.deepEqual(ids(readReplies(session, "a2", "a2", 25)), ["a3", "a1"]);
});

test("pick limits the number of replies", () => {
  assert.deepEqual(ids(readReplies(session, undefined, undefined, 1)), ["a3"]);
});

test("pi standing before the first reply of its branch is reported", () => {
  const r = readReplies(session, "u1", "a3", 25);
  assert.deepEqual(r.replies, []);
  assert.equal(r.beforeFirst, true);
});

test("a chain with a missing parent gives no replies, not another branch's", () => {
  const broken = [entry("a1", null, "assistant", text("old")), entry("a9", "gone", "assistant", text("orphan"))].join("\n");
  assert.deepEqual(readReplies(broken, undefined, undefined, 25).replies, []);
});

test("replies without text and broken lines are skipped", () => {
  const s = [
    entry("u1", null, "user", text("q")),
    entry("a1", "u1", "assistant", text("real")),
    "{not json",
    entry("a2", "a1", "assistant", [{ type: "toolCall", id: "c", name: "bash", arguments: {} }]),
  ].join("\r\n");
  assert.deepEqual(ids(readReplies(s, undefined, undefined, 25)), ["a1"]);
});
