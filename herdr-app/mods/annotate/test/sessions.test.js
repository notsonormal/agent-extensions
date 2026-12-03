// node --test herdr-app/mods/annotate/test/sessions.test.js
// Covers config.js (the container file) and sessions.js with a fake "herdr" module.
import assert from "node:assert/strict";
import test from "node:test";

import { findContainer, parseContainers } from "../config.js";
import { useFakeHerdr } from "./fake-herdr.js";

await useFakeHerdr();
const { locate, recentReplies } = await import("../sessions.js");

// ── config.js ────────────────────────────────────────────────────────────────

test("no container file, or an empty one, means no containers", () => {
  assert.deepEqual(parseContainers(null), []);
  assert.deepEqual(parseContainers("  "), []);
  assert.deepEqual(parseContainers("{}"), []);
});

test("the container file gives machine, service and container", () => {
  const text = JSON.stringify({ containers: [{ machine: "box", service: "ai-dev", container: "ai-dev-1" }, { service: "web", container: "w" }] });
  assert.deepEqual(parseContainers(text), [
    { machine: "box", service: "ai-dev", container: "ai-dev-1" },
    { machine: null, service: "web", container: "w" },
  ]);
});

test("a broken container file names the problem", () => {
  assert.throws(() => parseContainers("{oops"), /annotate\.json is not valid JSON/);
  assert.throws(() => parseContainers('{"containers":{}}'), /"containers" must be a list/);
  assert.throws(() => parseContainers('{"containers":[{"service":"x"}]}'), /containers\[0\] needs "service" and "container"/);
});

test("a container matches on machine (null for this computer) and a service word", () => {
  const list = [{ machine: "box", service: "ai-dev", container: "c1" }, { machine: null, service: "ai-dev", container: "c2" }];
  assert.equal(findContainer(list, "box", ["docker", "compose", "exec", "ai-dev", "pi"])?.container, "c1");
  assert.equal(findContainer(list, null, ["docker", "exec", "ai-dev", "bash"])?.container, "c2");
  assert.equal(findContainer(list, "other", ["docker", "exec", "ai-dev"]), undefined);
});

// ── sessions.js: locate ──────────────────────────────────────────────────────

function fake({ get, file = null, execOut } = {}) {
  const calls = { exec: [], read: [] };
  globalThis.fakeHerdr = {
    hc: async () => ({ code: 0, stdout: JSON.stringify(get), stderr: "" }),
    appHome: () => "/home/u/.config/herdr-app",
    readTextFile: async (path) => (calls.read.push(path), file),
    exec: async (cmd, args, opts) => (calls.exec.push({ cmd, args, opts }), { code: 0, stdout: JSON.stringify(execOut), stderr: "" }),
  };
  return calls;
}

const dockerFg = { pid: 99, argv: ["/usr/bin/docker", "compose", "exec", "ai-dev", "bash"] };

test("a local pi: no machine, no container", async () => {
  fake({ get: { address: "t1", created_ms: 5, foreground: { pid: 10, argv: ["pi"] } } });
  assert.deepEqual(await locate("t1"), { machine: null, container: null, id: "t1", created: 5, pid: 10 });
});

test("a pi in a listed container on another machine", async () => {
  const calls = fake({
    get: { address: "box/t1c", created_ms: 5, foreground: dockerFg },
    file: JSON.stringify({ containers: [{ machine: "box", service: "ai-dev", container: "ai-dev" }] }),
  });
  assert.deepEqual(await locate("box/t1c"), { machine: "box", container: "ai-dev", id: "t1c", created: 5, pid: 99 });
  assert.deepEqual(calls.read, ["/home/u/.config/herdr-app/annotate.json"]);
});

test("a pi in a container that the file does not list gives an error naming the file", async () => {
  fake({ get: { address: "box/t1c", foreground: dockerFg } });
  const r = await locate("box/t1c");
  assert.match(r.error, /\/home\/u\/\.config\/herdr-app\/annotate\.json does not list/);
});

// ── sessions.js: recentReplies ───────────────────────────────────────────────

const loc = { machine: "box", container: "ai-dev", id: "t1c", created: 5, pid: 99 };
const out = (extra) => ({ record: { session: "/s.jsonl" }, stale: null, exists: true, name: null, replies: [], beforeFirst: false, ...extra });

test("the session is read with docker exec node on the terminal's machine", async () => {
  const replies = [{ id: "a1", text: "hi", ts: null }];
  const calls = fake({ execOut: out({ replies, name: "n" }) });
  assert.deepEqual(await recentReplies(loc), { file: "/s.jsonl", name: "n", replies });
  const { cmd, args, opts } = calls.exec[0];
  assert.equal(cmd, "docker");
  assert.deepEqual(args.slice(0, 3), ["exec", "ai-dev", "node"]);
  assert.deepEqual(args.slice(-3), ["t1c", "5", "25"]);
  assert.equal(opts.on, "box");
});

test("each missing piece gives its own message", async () => {
  const cases = [
    [out({ record: null }), /has not reported its session\. Run \/reload/],
    [out({ stale: "its pi has exited" }), /is stale: its pi has exited/],
    [out({ record: { session: null } }), /--no-session/],
    [out({ beforeFirst: true }), /before the first reply/],
    [out({ replies: [] }), /has no reply in this session yet/],
  ];
  for (const [execOut, message] of cases) {
    fake({ execOut });
    assert.match((await recentReplies(loc)).error, message);
  }
});
