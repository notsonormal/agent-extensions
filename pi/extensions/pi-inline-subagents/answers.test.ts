// Tests of answers.ts: the background answers of a parent. Run with:
// node --test pi/extensions/pi-inline-subagents/answers.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import { ANSWER_TYPE, BackgroundAnswers, takeAnswerMessage } from "./answers.ts";

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A promise and the function that settles it. */
function later<T>(): { promise: Promise<T>; settle: (value: T) => void } {
  let settle!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (settle = resolve));
  return { promise, settle };
}

test("a run waits for its background answers and gets the ones with text, with their ids", async () => {
  const box = new BackgroundAnswers();
  box.reset();
  const a2 = later<string | undefined>();
  box.expect("a2", a2.promise);
  box.expect("a3", Promise.resolve(undefined));
  await tick();
  assert.equal(box.pending, true);
  assert.deepEqual(box.comingIds, ["a2"]);
  const next = box.next();
  a2.settle("a2 finished");
  await next;
  assert.equal(box.pending, false);
  assert.deepEqual(box.take(), [{ id: "a2", text: "a2 finished" }]);
  assert.deepEqual(box.take(), []);
  await box.next();
});

test("an answer of an earlier run neither keeps the new run waiting nor enters it", async () => {
  const box = new BackgroundAnswers();
  const late = later<string>();
  box.expect("a2", late.promise);
  // The run failed and was continued before the stopped kid's answer settled.
  box.reset();
  assert.equal(box.pending, false);
  const fresh = later<string>();
  box.expect("a4", fresh.promise);
  late.settle("Background sub-agent a2 failed: aborted");
  await tick();
  assert.equal(box.pending, true, "the old answer did not count down the new run's");
  assert.deepEqual(box.take(), []);
  fresh.settle("a4 finished");
  await tick();
  assert.equal(box.pending, false);
  assert.deepEqual(box.take(), [{ id: "a4", text: "a4 finished" }]);
});

test("a reset wakes a run that waits for answers", async () => {
  const box = new BackgroundAnswers();
  box.expect("a2", new Promise(() => {}));
  const next = box.next();
  box.reset();
  await next;
  assert.equal(box.pending, false);
});

test("takeFor removes the answers of one sub-agent and leaves the others", async () => {
  const box = new BackgroundAnswers();
  box.expect("a2", Promise.resolve("a2 finished"));
  box.expect("a3", Promise.resolve("a3 finished"));
  await tick();
  assert.deepEqual(box.takeFor("a2"), [{ id: "a2", text: "a2 finished" }]);
  assert.deepEqual(box.takeFor("a2"), [], "an answer leaves the box once");
  assert.deepEqual(box.take(), [{ id: "a3", text: "a3 finished" }]);
});

test("the arrival hook runs once per answer with text, after it is in the box", async () => {
  const seen: string[][] = [];
  const box = new BackgroundAnswers(() => seen.push(box.take().map((a) => a.id)));
  box.expect("a2", Promise.resolve("a2 finished"));
  box.expect("a3", Promise.resolve(undefined));
  box.expect("a4", Promise.reject(new Error("boom")));
  await tick();
  assert.deepEqual(seen, [["a2"]]);
  assert.equal(box.pending, false);
});

test("the ids still to come name a sub-agent once, while any of its answers is to come", async () => {
  const box = new BackgroundAnswers();
  const first = later<string>();
  box.expect("a2", first.promise);
  box.expect("a2", new Promise(() => {}));
  box.expect("a5", new Promise(() => {}));
  assert.deepEqual(box.comingIds, ["a2", "a5"]);
  first.settle("a2 finished");
  await tick();
  assert.deepEqual(box.comingIds, ["a2", "a5"]);
});

test("waitFor resolves when the last asked answer comes, and leaves the answers in the box", async () => {
  const box = new BackgroundAnswers();
  const a2 = later<string>();
  const a3 = later<string>();
  box.expect("a2", a2.promise);
  box.expect("a3", a3.promise);
  box.expect("a4", new Promise(() => {}));
  let done = false;
  const wait = box.waitFor(["a2", "a3"], 60_000).then(() => (done = true));
  a2.settle("A2");
  await tick();
  assert.equal(done, false, "a3 is still to come");
  a3.settle("A3");
  await wait;
  assert.deepEqual(box.heldIds, ["a2", "a3"]);
  assert.deepEqual(box.comingIds, ["a4"]);
});

test("waitFor resolves at its timeout and on abort, with the asked answers still to come", async () => {
  const box = new BackgroundAnswers();
  box.expect("a2", new Promise(() => {}));
  const started = Date.now();
  await box.waitFor(["a2"], 20);
  assert.ok(Date.now() - started >= 15);
  assert.deepEqual(box.comingIds, ["a2"]);
  const stop = new AbortController();
  const wait = box.waitFor(["a2"], 60_000, stop.signal);
  stop.abort();
  await wait;
  await box.waitFor(["a2"], 60_000, stop.signal); // already aborted: returns at once
  assert.deepEqual(box.comingIds, ["a2"]);
});

test("waitFor returns at once for ids with nothing to come, and on reset", async () => {
  const box = new BackgroundAnswers();
  await box.waitFor(["a9"], 60_000);
  box.expect("a2", new Promise(() => {}));
  const wait = box.waitFor(["a2"], 60_000);
  box.reset();
  await wait;
});

test("an answer message takes every held answer and names those still to come", async () => {
  const box = new BackgroundAnswers();
  assert.equal(takeAnswerMessage(box, true), undefined);
  box.expect("a2", Promise.resolve("A2"));
  box.expect("a3", new Promise(() => {}));
  await tick();
  const message = takeAnswerMessage(box, true);
  assert.equal(message?.customType, ANSWER_TYPE);
  assert.match(message?.content ?? "", /^A2\n\n---\n\nStill running: a3\./);
  assert.equal(takeAnswerMessage(box, true), undefined, "the answer left the box");
});
