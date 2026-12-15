// Tests of pin-task.ts. Run with:
// node --test pi/extensions/pi-inline-subagents/pin-task.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import { PIN_PREFIX, pinTask } from "./pin-task.ts";
import { skipInChild } from "./skip.ts";

const TASK = "Goal: build X.\nStep 1: a.\nStep 9: write the report.";
const user = (content: unknown) => ({ role: "user", content, timestamp: 1 });
const summary = (text: string) => ({ role: "compactionSummary", summary: text, tokensBefore: 1, timestamp: 1 });
const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
const text = (message: any): string => message.content.map((b: any) => b.text).join("");

test("no compaction summary: undefined", () => {
  assert.equal(pinTask([user(TASK), assistant("hi")], TASK), undefined);
  assert.equal(pinTask([], TASK), undefined);
});

test("summary and no task in a user message: inserted right after the summary, nothing else moved", () => {
  const messages = [summary("s"), user("later steer"), assistant("tail")];
  const out = pinTask<any>(messages, TASK, 42)!;
  assert.equal(out.length, 4);
  assert.equal(out[0], messages[0]);
  assert.equal(out[1].role, "user");
  assert.equal(text(out[1]), PIN_PREFIX + TASK);
  assert.equal(out[1].timestamp, 42);
  assert.equal(out[2], messages[1]);
  assert.equal(out[3], messages[2]);
  assert.equal(messages.length, 3, "input is not mutated");
});

test("two summaries: inserted after the last one", () => {
  const messages = [summary("old"), user("a"), summary("new"), assistant("tail")];
  const out = pinTask(messages, TASK)!;
  assert.equal(out.length, 5);
  assert.equal(out[2], messages[2]);
  assert.equal(out[3].role, "user");
  assert.equal(text(out[3]), PIN_PREFIX + TASK);
  assert.equal(out[4], messages[3]);
});

test("the task already in a kept user message (string content): undefined", () => {
  assert.equal(pinTask([summary("s"), user("before " + TASK + " after")], TASK), undefined);
});

test("the task already in a kept user message (block content): undefined", () => {
  assert.equal(pinTask([summary("s"), user([{ type: "text", text: TASK }])], TASK), undefined);
  assert.equal(pinTask([summary("s"), user([{ type: "text", text: "Goal: build X.\n" }, { type: "text", text: "Step 1: a.\nStep 9: write the report." }])], TASK), undefined);
});

test("the pinned message itself counts as present, so a second call changes nothing", () => {
  const once = pinTask([summary("s")], TASK)!;
  assert.equal(pinTask(once, TASK), undefined);
});

test("the task in a message that is not a user message does not block the insert", () => {
  assert.ok(pinTask([summary(TASK), assistant(TASK)], TASK));
});

test("a user message with only part of the task does not block the insert", () => {
  assert.ok(pinTask([summary("s"), user("Goal: build X.")], TASK));
});

test("image blocks are ignored when reading a user message", () => {
  assert.ok(pinTask([summary("s"), user([{ type: "image", data: "x", mimeType: "image/png" }])], TASK));
});

test("empty task: undefined", () => {
  assert.equal(pinTask([summary("s")], ""), undefined);
});

test("the inline extension of the child is not skipped by skipInChild", () => {
  assert.equal(skipInChild("/ext/pi-inline-subagents", "<inline:pin-task>"), false);
});
