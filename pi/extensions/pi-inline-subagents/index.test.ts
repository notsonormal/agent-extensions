// Tests of the pi-inline-subagents parts that do not need pi: role files, the
// child's tool set, text formats, skipped extensions, the list selection keys,
// which children the widget and the view list, and the run limit.
// Run with:
// node --test pi/extensions/pi-inline-subagents/index.test.ts
//
// index.ts, child.ts, viewer.ts and widget.ts import pi's packages, which plain
// node cannot load from this repo. Those parts were tested by hand in a pi window.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

import { childRequestOptions } from "./cache.ts";
import { errorText, formatElapsed, formatTokens } from "./format.ts";
import { LINGER_MS, recentlyDone, viewChildren, widgetRows } from "./listing.ts";
import { childTools, loadRoles, parseRole } from "./roles.ts";
import { type Place, RunLimit } from "./run-limit.ts";
import { selectKey } from "./selection.ts";
import { skipInChild } from "./skip.ts";

// ── cache ────────────────────────────────────────────────────────────────────

test("a child request asks for the short cache unless an option is set", () => {
  assert.deepEqual(childRequestOptions(undefined), { cacheRetention: "short" });
  assert.deepEqual(childRequestOptions({ maxTokens: 5 }), { maxTokens: 5, cacheRetention: "short" });
  assert.deepEqual(childRequestOptions({ cacheRetention: "none" }), { cacheRetention: "none" });
});

// ── listing ──────────────────────────────────────────────────────────────────

const NOW = 1_000_000;
const kid = (name: string, status: string, endedAgo?: number, dismissed = false) => ({
  name,
  status,
  running: status === "running",
  endedAt: endedAgo === undefined ? undefined : NOW - endedAgo,
  dismissed,
});
const names = (list: { name: string }[]) => list.map((c) => c.name);

test("the widget drops a success at once and keeps a failure for a while", () => {
  const list = [
    kid("run", "running"),
    kid("ok", "done", 1),
    kid("bad", "failed", 1),
    kid("stopped", "aborted", 1),
    kid("old", "failed", LINGER_MS),
    kid("hidden", "failed", 1, true),
  ];
  assert.deepEqual(names(widgetRows(list, NOW)), ["run", "bad", "stopped"]);
  assert.equal(recentlyDone(list, NOW), 1);
  assert.equal(recentlyDone([kid("ok", "done", LINGER_MS)], NOW), 0);
});

test("the view lists running and recently finished children, and keeps the open one", () => {
  const old = kid("old", "done", LINGER_MS + 5);
  const list = [kid("run", "running"), kid("ok", "done", 1), kid("bad", "failed", 1), old, kid("hidden", "done", 1, true)];
  assert.deepEqual(names(viewChildren(list, NOW)), ["run", "ok", "bad"]);
  assert.deepEqual(names(viewChildren(list, NOW, old)), ["run", "ok", "bad", "old"]);
});

// ── roles ────────────────────────────────────────────────────────────────────

test("a role file gives its frontmatter keys and body", () => {
  const role = parseRole(
    [
      "---",
      "name: Explore",
      'description: "Read-only search"',
      "model: anthropic/claude-haiku-5-5",
      "tools: read, bash, grep",
      "thinking: low",
      "permission:",
      "  edit: deny",
      "---",
      "Search only. Do not edit.",
      "",
    ].join("\n"),
    "/x/Explore.md",
  );
  assert.deepEqual(role, {
    name: "Explore",
    description: "Read-only search",
    model: "anthropic/claude-haiku-5-5",
    tools: ["read", "bash", "grep"],
    thinking: "low",
    prompt: "Search only. Do not edit.",
    file: "/x/Explore.md",
  });
});

test("role tools may be a flow array or a block list", () => {
  const flow = parseRole('---\nname: scout\ntools: ["read", \'ls\', grep]\n---\n', "/x/scout.md");
  assert.deepEqual(flow.tools, ["read", "ls", "grep"]);
  const block = parseRole("---\nname: scout\ntools:\n  - read\n  - \"bash\"\nmodel: a/b\n---\n", "/x/scout.md");
  assert.deepEqual(block.tools, ["read", "bash"]);
  assert.equal(block.model, "a/b");
  const empty = parseRole("---\ntools: []\n---\n", "/x/none.md");
  assert.equal(empty.tools, undefined);
});

test("a role file without frontmatter is named after the file", () => {
  const role = parseRole("Just a prompt.\r\n", "/x/helper.md");
  assert.equal(role.name, "helper");
  assert.equal(role.prompt, "Just a prompt.");
  assert.equal(role.tools, undefined);
  assert.equal(role.model, undefined);
});

test("a project role replaces a global role of the same name", (t) => {
  const agentDir = mkdtempSync(path.join(tmpdir(), "subagents-agent-"));
  const cwd = mkdtempSync(path.join(tmpdir(), "subagents-cwd-"));
  t.after(() => {
    rmSync(agentDir, { recursive: true, force: true });
    rmSync(cwd, { recursive: true, force: true });
  });
  mkdirSync(path.join(agentDir, "agents"));
  mkdirSync(path.join(cwd, ".pi", "agents"), { recursive: true });
  writeFileSync(path.join(agentDir, "agents", "Plan.md"), "---\nname: Plan\nmodel: a/global\n---\n");
  writeFileSync(path.join(agentDir, "agents", "Other.md"), "---\nname: Other\n---\n");
  writeFileSync(path.join(cwd, ".pi", "agents", "Plan.md"), "---\nname: Plan\nmodel: b/project\n---\n");
  writeFileSync(path.join(cwd, ".pi", "agents", "notes.txt"), "not a role");

  const roles = loadRoles(agentDir, cwd);
  assert.deepEqual([...roles.keys()].sort(), ["Other", "Plan"]);
  assert.equal(roles.get("Plan")?.model, "b/project");
});

test("missing role folders give no roles", () => {
  assert.equal(loadRoles(path.join(tmpdir(), "no-such-agent-dir"), path.join(tmpdir(), "no-such-cwd")).size, 0);
});

// ── child tools ──────────────────────────────────────────────────────────────

test("without a role a child gets the parent's active tools, without subagent", () => {
  assert.deepEqual(childTools(["read", "bash", "subagent", "edit"]), ["read", "bash", "edit"]);
});

test("a role narrows the parent's tools", () => {
  assert.deepEqual(childTools(["read", "bash", "edit", "write"], { tools: ["read", "bash"] }), ["read", "bash"]);
});

test("a role never adds a tool the parent lacks (plan mode stays read-only)", () => {
  assert.deepEqual(childTools(["read", "bash"], { tools: ["read", "edit", "write", "subagent"] }), ["read"]);
});

// ── formats ──────────────────────────────────────────────────────────────────

test("token counts use pi's footer format", () => {
  const cases: [number, string][] = [
    [0, "0"],
    [999, "999"],
    [1000, "1.0k"],
    [8123, "8.1k"],
    [12_345, "12k"],
    [999_499, "999k"],
    [1_000_000, "1.0M"],
    [12_500_000, "13M"],
  ];
  for (const [count, text] of cases) assert.equal(formatTokens(count), text, String(count));
});

test("elapsed time is seconds under a minute, then minutes and padded seconds", () => {
  assert.equal(formatElapsed(0), "0s");
  assert.equal(formatElapsed(59_400), "59s");
  assert.equal(formatElapsed(60_000), "1m00s");
  assert.equal(formatElapsed(185_000), "3m05s");
});

test("errorText gives the message of an Error and the text of anything else", () => {
  assert.equal(errorText(new Error("boom")), "boom");
  assert.equal(errorText("plain"), "plain");
});

// ── extensions a child skips ─────────────────────────────────────────────────

test("a child skips this extension wherever it is installed", () => {
  const own = "C:\\p\\.pi\\git\\github.com\\me\\agent-extensions\\pi\\extensions\\pi-inline-subagents";
  assert.equal(skipInChild(own, own + "\\index.ts"), true);
  assert.equal(skipInChild(own, "c:/P/.pi/git/github.com/me/agent-extensions/pi/extensions/pi-inline-subagents/index.ts"), true);
  assert.equal(skipInChild("/home/u/.pi/agent/extensions/x/", "/home/u/.pi/agent/extensions/x/index.ts"), true);
});

test("a child skips the terminal trackers, by new and old name", () => {
  const own = "/a/pi-inline-subagents";
  assert.equal(skipInChild(own, "/repo/pi/extensions/annotate-session/index.ts"), true);
  assert.equal(skipInChild(own, "/repo/.pi/extensions/herdr-session/index.ts"), true);
});

test("a child skips pi-session-search, as a local folder or an npm package", () => {
  const own = "/a/pi-inline-subagents";
  assert.equal(skipInChild(own, "/workspace/pi-session-search"), true);
  assert.equal(skipInChild(own, "/workspace/pi-session-search/dist/index.js"), true);
  assert.equal(skipInChild(own, "/home/u/.pi/agent/npm/node_modules/pi-session-search/dist/index.js"), true);
  assert.equal(skipInChild(own, "/workspace/pi-session-search-extra/index.ts"), false);
});

test("a child loads other extensions, also ones with a similar folder name", () => {
  const own = "/a/pi-inline-subagents";
  assert.equal(skipInChild(own, "/a/pi-inline-subagents-extra/index.ts"), false);
  assert.equal(skipInChild(own, "/home/u/.pi/agent/npm/node_modules/pi-blackhole/index.ts"), false);
  assert.equal(skipInChild(own, "/repo/.pi/extensions/pi-plan-mode/index.ts"), false);
});

// ── list selection ───────────────────────────────────────────────────────────

test("down on an empty editor selects the first row", () => {
  assert.deepEqual(selectKey(undefined, 2, "down", true), { selected: 0, consume: true });
});

test("down does not select when the editor is busy or the list is empty", () => {
  assert.deepEqual(selectKey(undefined, 2, "down", false), { selected: undefined, consume: false });
  assert.deepEqual(selectKey(undefined, 0, "down", true), { selected: undefined, consume: false });
});

test("with no selection, other keys reach the editor", () => {
  for (const key of ["up", "enter", "x", "escape", "other"] as const) {
    assert.deepEqual(selectKey(undefined, 2, key, true), { selected: undefined, consume: false }, key);
  }
});

test("down and up move inside the list; up from the first row leaves it", () => {
  assert.equal(selectKey(0, 3, "down", false).selected, 1);
  assert.equal(selectKey(2, 3, "down", false).selected, 2);
  assert.equal(selectKey(2, 3, "up", false).selected, 1);
  assert.deepEqual(selectKey(0, 3, "up", false), { selected: undefined, consume: true });
});

test("enter opens the selected row and leaves the list", () => {
  assert.deepEqual(selectKey(1, 3, "enter", false), { selected: undefined, action: "open", index: 1, consume: true });
});

test("x stops or hides the selected row and keeps the selection", () => {
  assert.deepEqual(selectKey(1, 3, "x", false), { selected: 1, action: "stop", index: 1, consume: true });
});

test("escape leaves the list without passing the key on", () => {
  assert.deepEqual(selectKey(1, 3, "escape", false), { selected: undefined, consume: true });
});

test("any other key leaves the list and reaches the editor", () => {
  assert.deepEqual(selectKey(1, 3, "other", false), { selected: undefined, consume: false });
});

test("a selection past the end, after rows went away, applies to the last row", () => {
  assert.deepEqual(selectKey(4, 2, "enter", false), { selected: undefined, action: "open", index: 1, consume: true });
  assert.deepEqual(selectKey(1, 0, "enter", false), { selected: undefined, consume: false });
});

// ── run limit ────────────────────────────────────────────────────────────────

const DEAD_PID = 999_999;
const limitAlive = (pid?: number) => pid !== DEAD_PID;
const newLimit = (root: string) => new RunLimit(root, { pollMs: 10, alive: limitAlive });
const limitRoot = () => mkdtempSync(path.join(tmpdir(), "run-limit-"));
const folders = (root: string) => readdirSync(root).filter((name) => !name.startsWith("."));
const enterMany = (limit: RunLimit, count: number, model = "go/x") =>
  Promise.all(Array.from({ length: count }, () => limit.enter("scout", model)));
// True when the place gets ready within the wait; the wait is long so a busy machine does not fail the test.
const ready = (place: Place, waitMs = 2000) =>
  Promise.race([place.ready.then(() => true), new Promise((resolve) => setTimeout(() => resolve(false), waitMs))]);

// Writes a job folder as another pi process would.
function writeJob(root: string, id: string, fields: Record<string, unknown>) {
  const dir = path.join(root, id);
  mkdirSync(dir);
  const job = { id, dir, status: "running", queuedAt: 1, role: { name: "scout", model: "go/x" }, parentPid: process.pid, ...fields };
  writeFileSync(path.join(dir, "job.json"), JSON.stringify(job));
}

test("five sub-agents of a provider run and the sixth waits for a place", async () => {
  const root = limitRoot();
  const limit = newLimit(root);
  const running = await enterMany(limit, 5);
  assert.ok(running.every((p) => p.queued === undefined));
  const sixth = await limit.enter("scout", "go/x");
  assert.equal(sixth.queued, 1);
  const other = await limit.enter("scout", "anthropic/y");
  assert.equal(other.queued, undefined);
  running[0].release();
  assert.equal(await ready(sixth), true);
  assert.equal(sixth.queued, undefined);
  for (const p of [...running.slice(1), sixth, other]) p.release();
  assert.deepEqual(folders(root), []);
});

test("the places count over every process, delegates included", async () => {
  const root = limitRoot();
  writeJob(root, "delegate1", {});
  const elsewhere = newLimit(root);
  const theirs = await enterMany(elsewhere, 4);
  const mine = await newLimit(root).enter("scout", "go/x");
  assert.equal(mine.queued, 1);
  // The other process frees a place; only the poll of this process sees it.
  theirs[0].release();
  assert.equal(await ready(mine), true);
  mine.release();
  for (const p of theirs.slice(1)) p.release();
});

test("a stopped sub-agent leaves the queue and its folder", async () => {
  const root = limitRoot();
  const limit = newLimit(root);
  const running = await enterMany(limit, 5);
  const first = await limit.enter("scout", "go/x");
  const second = await limit.enter("scout", "go/x");
  assert.equal(second.queued, 2);
  first.cancel();
  await assert.rejects(first.ready);
  await limit.drain();
  assert.equal(second.queued, 1);
  assert.equal(folders(root).length, 6);
  // A cancel after the start does nothing; release gives the place up.
  running[0].cancel();
  assert.equal(folders(root).length, 6);
  running[0].release();
  assert.equal(await ready(second), true);
  for (const p of [...running.slice(1), second]) p.release();
});

test("the folders of ended processes free their places and are removed", async () => {
  const root = limitRoot();
  for (let i = 0; i < 3; i++) writeJob(root, `inline-dead${i}`, { provider: "go", parentPid: DEAD_PID, inProcess: true });
  // A later process got the pid of an ended one: the start time tells them apart.
  for (let i = 0; i < 2; i++) writeJob(root, `inline-reused${i}`, { provider: "go", parentStartTime: -1, inProcess: true });
  const limit = newLimit(root);
  assert.deepEqual(folders(root), []);
  const place = await limit.enter("scout", "go/x");
  assert.equal(place.queued, undefined);
  const [name] = folders(root);
  const job = JSON.parse(readFileSync(path.join(root, name, "job.json"), "utf8"));
  assert.equal(job.status, "running");
  assert.equal(job.inProcess, true);
  place.release();
  assert.equal(existsSync(path.join(root, name)), false);
});

test("a failed claim leaves no folder behind", async () => {
  const root = limitRoot();
  const limit = newLimit(root);
  // An old folder in place of the lock file: breaking the stale lock fails at once, as rm of a folder.
  const lock = path.join(root, ".queue.lock");
  mkdirSync(lock);
  utimesSync(lock, 0, 0);
  await assert.rejects(limit.enter("scout", "go/x"));
  assert.deepEqual(folders(root), []);
});
