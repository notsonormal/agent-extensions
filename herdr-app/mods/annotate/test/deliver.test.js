// node --test herdr-app/mods/annotate/test/deliver.test.js
// deliver.js imports the app's "herdr" module; fake-herdr.js stands in for it.
import assert from "node:assert/strict";
import test from "node:test";

import { useFakeHerdr } from "./fake-herdr.js";

await useFakeHerdr();
const { deliver, failureStatus, unready } = await import("../deliver.js");

const ready = { state: "live", foreground: { pid: 42 }, reported: true, status: { app: "pi", state: "idle" } };
const err = (kind, message) => ({ code: 3, stdout: "", stderr: JSON.stringify({ error: { kind, message } }) });

/** Fake hc: `get` answers with `facts` (or an error result), `send` with `send`. Records the calls. */
function fakeHc(facts, send = { code: 0, stdout: "", stderr: "" }) {
  const calls = [];
  globalThis.fakeHerdr = {
    hc: async (args) => {
      calls.push(args);
      if (args[0] === "get") return facts.code !== undefined ? facts : { code: 0, stdout: JSON.stringify(facts), stderr: "" };
      return send;
    },
  };
  return calls;
}

test("a ready pi gets the text with hc send", async () => {
  const calls = fakeHc(ready);
  assert.deepEqual(await deliver("t7", 42, "hello"), { ok: true });
  assert.deepEqual(calls, [["get", "t7", "--json"], ["send", "t7", "hello"]]);
});

for (const [why, facts, message] of [
  ["the terminal finished", { ...ready, state: "finished" }, "t7 has finished"],
  ["another program runs", { ...ready, foreground: { pid: 7 } }, "pi no longer runs in t7"],
  ["pi did not report its state", { ...ready, reported: false }, "pi in t7 has not reported its state to hc"],
  ["pi quit to a container shell (status gone)", { ...ready, status: null }, "pi no longer runs in t7"],
]) {
  test(`nothing is sent when ${why}`, async () => {
    const calls = fakeHc(facts);
    assert.deepEqual(await deliver("t7", 42, "hello"), { ok: false, kind: "unavailable", message });
    assert.equal(calls.length, 1);
    assert.equal(unready(facts, 42, "t7"), message);
  });
}

test("hc errors map to blocked, unavailable or failed", async () => {
  fakeHc(ready, err("blocked", "pi is at a dialog"));
  assert.deepEqual(await deliver("t7", 42, "x"), { ok: false, kind: "blocked", message: "pi is at a dialog" });

  for (const kind of ["not_found", "finished", "machine_unknown", "unavailable"]) {
    fakeHc(err(kind, "gone"));
    assert.deepEqual(await deliver("t7", 42, "x"), { ok: false, kind: "unavailable", message: "gone" }, kind);
  }

  fakeHc(ready, err("io", "broken pipe"));
  assert.deepEqual(await deliver("t7", 42, "x"), { ok: false, kind: "failed", message: "io: broken pipe" });

  fakeHc(ready, { code: 1, stdout: "", stderr: "plain text" });
  assert.deepEqual(await deliver("t7", 42, "x"), { ok: false, kind: "failed", message: "plain text" });
});

test("the footer line says what happened and how to retry", () => {
  assert.equal(failureStatus({ kind: "blocked" }, "pi", true, "ctrl+enter"), "pi is at a dialog · copied to clipboard · ctrl+enter retry");
  assert.equal(failureStatus({ kind: "unavailable", message: "gone" }, "pi", false, "r"), "no agent to send to (gone) · r retry");
  assert.equal(failureStatus({ kind: "failed", message: "boom" }, "pi", true, "r"), "send failed: boom · r retry");
});
