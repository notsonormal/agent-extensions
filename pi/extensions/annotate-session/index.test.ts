// Tests of annotate-session: the record a session start writes, and when quit
// removes it. Run with:
// node --test pi/extensions/annotate-session/index.test.ts

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

import { setup, terminalId } from "./index.ts";

function fakePi() {
  const handlers = new Map<string, Function>();
  return { handlers, on: (name: string, fn: Function) => handlers.set(name, fn) };
}

function start(t: test.TestContext, env: Record<string, string | undefined>, pid = 100) {
  const dir = mkdtempSync(path.join(tmpdir(), "annotate-session-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const pi = fakePi();
  setup(pi, { dir, env, pid, now: () => 1234 });
  const tree = { leaf: "e2" as string | null, entries: [{ id: "e1" }, { id: "e2" }] };
  const ctx = (session: string | undefined) => ({
    cwd: "/workspace/project",
    sessionManager: { getSessionFile: () => session, getLeafId: () => tree.leaf, getEntries: () => tree.entries },
  });
  return {
    dir,
    pi,
    tree,
    sessionStart: (session: string | undefined) => pi.handlers.get("session_start")?.({ reason: "startup" }, ctx(session)),
    treeMove: (session: string, leaf: string | null) => { tree.leaf = leaf; pi.handlers.get("session_tree")?.({}, ctx(session)); },
    shutdown: (reason: string) => pi.handlers.get("session_shutdown")?.({ reason }),
    record: (id: string) => JSON.parse(readFileSync(path.join(dir, `${id}.json`), "utf8")),
  };
}

test("a session start writes the terminal's record", (t) => {
  const s = start(t, { HC_TERMINAL_ID: "t18" });
  s.sessionStart("/s/a.jsonl");
  assert.deepEqual(s.record("t18"), {
    terminal: "t18", session: "/s/a.jsonl", cwd: "/workspace/project", pid: 100, at: 1234, leaf: "e2", tip: "e2",
  });
});

test("a /tree move records the new leaf and the file's newest entry", (t) => {
  const s = start(t, { HC_TERMINAL_ID: "t18" });
  s.sessionStart("/s/a.jsonl");
  s.treeMove("/s/a.jsonl", "e1");
  assert.equal(s.record("t18").leaf, "e1");
  assert.equal(s.record("t18").tip, "e2");
  s.treeMove("/s/a.jsonl", null);
  assert.equal(s.record("t18").leaf, null);
});

test("a later session start (/new, /resume) replaces the record", (t) => {
  const s = start(t, { HC_TERMINAL_ID: "t18" });
  s.sessionStart("/s/a.jsonl");
  s.sessionStart("/s/b.jsonl");
  assert.equal(s.record("t18").session, "/s/b.jsonl");
});

test("an ephemeral session records null", (t) => {
  const s = start(t, { HC_TERMINAL_ID: "t1" });
  s.sessionStart(undefined);
  assert.equal(s.record("t1").session, null);
});

test("outside Herdr nothing is registered", (t) => {
  const s = start(t, {});
  assert.equal(s.pi.handlers.size, 0);
});

test("only plain terminal ids are used as file names", () => {
  assert.equal(terminalId({ HC_TERMINAL_ID: "t18" }), "t18");
  assert.equal(terminalId({ HC_TERMINAL_ID: " t2 " }), "t2");
  assert.equal(terminalId({ HC_TERMINAL_ID: "../t1" }), null);
  assert.equal(terminalId({ HC_TERMINAL_ID: "" }), null);
  assert.equal(terminalId({}), null);
});

test("quit removes this process's record", (t) => {
  const s = start(t, { HC_TERMINAL_ID: "t18" });
  s.sessionStart("/s/a.jsonl");
  s.shutdown("quit");
  assert.equal(existsSync(path.join(s.dir, "t18.json")), false);
});

test("a shutdown that starts another session keeps the record", (t) => {
  const s = start(t, { HC_TERMINAL_ID: "t18" });
  s.sessionStart("/s/a.jsonl");
  for (const reason of ["reload", "new", "resume", "fork"]) s.shutdown(reason);
  assert.equal(s.record("t18").session, "/s/a.jsonl");
});

test("quit leaves another process's record", (t) => {
  const s = start(t, { HC_TERMINAL_ID: "t18" }, 100);
  writeFileSync(path.join(s.dir, "t18.json"), JSON.stringify({ terminal: "t18", pid: 200 }));
  s.shutdown("quit");
  assert.equal(s.record("t18").pid, 200);
});
