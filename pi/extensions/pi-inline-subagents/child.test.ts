// A child does not count as finished while rate-limit-wait has a resume pending for
// its session (rate-limit-wait/resume-slot.ts). The session is a stand-in with the
// two members untilDone() reads. Run with:
// node --test pi/extensions/pi-inline-subagents/child.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import { markResumePending } from "../rate-limit-wait/resume-slot.ts";
import { Child } from "./child.ts";

function child(): Child {
  return new Child({
    id: "a1",
    depth: 1,
    role: "implementer",
    description: "test",
    task: "test",
    background: false,
    cwd: "/tmp",
    agentDir: "/tmp",
    tools: { allowed: [], active: [] },
    skipExtensions: () => false,
    // No model, so the child takes no place in the run limit.
    runLimit: {} as any,
  });
}

function session(id: string) {
  let idleWaits = 0;
  return {
    stub: { waitForIdle: async () => void idleWaits++, sessionManager: { getSessionId: () => id } } as any,
    idleWaits: () => idleWaits,
  };
}

const untilDone = (c: Child, s: unknown): Promise<void> => (c as any).untilDone(s);
const settledWithin = (p: Promise<void>, ms: number) =>
  Promise.race([p.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), ms))]);

test("untilDone returns when the session is idle and no resume is pending", async () => {
  const s = session("s-none");
  assert.equal(await settledWithin(untilDone(child(), s.stub), 100), true);
  assert.equal(s.idleWaits(), 1);
});

test("untilDone waits for a pending resume, then for the resumed run", async () => {
  const s = session("s-resume");
  const release = markResumePending("s-resume");
  const done = untilDone(child(), s.stub);
  assert.equal(await settledWithin(done, 100), false);
  release();
  assert.equal(await settledWithin(done, 100), true);
  assert.equal(s.idleWaits(), 2);
});

test("untilDone gives up a pending resume when the child is stopped", async () => {
  const s = session("s-stopped");
  const release = markResumePending("s-stopped");
  const c = child();
  const done = untilDone(c, s.stub);
  assert.equal(await settledWithin(done, 100), false);
  c.markStopped("parent" as any);
  assert.equal(await settledWithin(done, 100), true);
  release();
});

test("a child stopped in an earlier run waits for a pending resume in the next run", async () => {
  const s = session("s-next-run");
  const c = child();
  c.markStopped("parent" as any);
  await c.prepareRun(false);
  const release = markResumePending("s-next-run");
  const done = untilDone(c, s.stub);
  assert.equal(await settledWithin(done, 100), false);
  release();
  assert.equal(await settledWithin(done, 100), true);
});
