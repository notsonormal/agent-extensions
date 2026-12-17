// Tests of the pi-inline-subagents parts that do not need pi: role files, the
// tree of sub-agents (tools by level, ownership, stop order, tree order), text
// formats, skipped extensions, the list selection keys, which children the widget
// and the view list, the run limit, and a sub-agent's place in it across waits
// (PlaceHolder). answers.test.ts tests the background answers.
// Run with:
// node --test pi/extensions/pi-inline-subagents/index.test.ts
//
// index.ts, child.ts, tools.ts, viewer.ts and widget.ts import pi's packages, which
// plain node cannot load from this repo. Those parts were tested by hand in pi.

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

import { childRequestOptions } from "./cache.ts";
import {
  answersText,
  childLabel,
  endText,
  errorText,
  formatElapsed,
  formatTokens,
  modelId,
  noPlaceText,
  unregisteredToolsText,
  waitText,
  withEarlierAnswers,
  withSteers,
} from "./format.ts";
import { LINGER_MS, recentlyDone, viewChildren, widgetRows } from "./listing.ts";
import { PlaceHolder, type PlaceSource } from "./place-holder.ts";
import { loadRoles, parseRole } from "./roles.ts";
import { type Place, RunLimit } from "./run-limit.ts";
import { selectKey } from "./selection.ts";
import { skipInChild } from "./skip.ts";
import { isSubagentSession, markSubagentSession, unmarkSubagentSession } from "./session-ids.ts";
import {
  MAX_DEPTH,
  notOwnChildText,
  ownChild,
  SUBAGENT_TOOLS,
  subagentPrompt,
  subtreeDeepestFirst,
  loadableTools,
  type RegisteredTool,
  type TreeNode,
  toolsForChild,
  treeOrder,
} from "./tree.ts";

// ── cache ────────────────────────────────────────────────────────────────────

test("a child request asks for the short cache unless an option is set", () => {
  assert.deepEqual(childRequestOptions(undefined), { cacheRetention: "short" });
  // Typed as pi's request options are: cacheRetention is one of their optional keys.
  const options: { maxTokens?: number; cacheRetention?: string } = { maxTokens: 5 };
  assert.deepEqual(childRequestOptions(options), { maxTokens: 5, cacheRetention: "short" });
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

test("a parent stays listed while a kid runs, so the kid is never shown alone", () => {
  const running = kid("kid", "running");
  const parent = { ...kid("parent", "done", LINGER_MS + 5), kids: [running] };
  const gone = { ...kid("gone", "done", LINGER_MS + 5), kids: [kid("old", "done", LINGER_MS + 5)] };
  assert.deepEqual(names(viewChildren([parent, running, gone], NOW)), ["parent", "kid"]);
  assert.deepEqual(names(widgetRows([parent, running, gone], NOW)), ["parent", "kid"]);
  // A kid two levels down keeps both above it.
  const deep = kid("deep", "running");
  const middle = { ...kid("middle", "done", LINGER_MS + 5), kids: [deep] };
  const top = { ...kid("top", "done", LINGER_MS + 5), kids: [middle] };
  assert.deepEqual(names(viewChildren([top, middle, deep], NOW)), ["top", "middle", "deep"]);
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

const ALL = ["read", "bash", "edit", "subagent", "subagent_send", "subagent_stop"];
/** A parent whose active and registered tools are the same. */
const same = (names: string[]) => ({ active: names, registered: names });

// A fresh Claude parent with pi-web-access in "auto" mode: the loader is active, the web tools
// are only registered, and so are the built-in ls, find and grep.
const WEB = ["web_search", "fetch_content", "get_search_content", "source_check"];
const FRESH_PARENT = {
  active: ["read", "bash", "edit", "write", "web_enable", "subagent", "subagent_send", "subagent_stop"],
  registered: ["read", "bash", "edit", "write", "grep", "find", "ls", "web_enable", ...WEB, "subagent", "subagent_send", "subagent_stop"],
};
const RESEARCHER = { tools: ["read", "ls", "find", "grep", "bash", ...WEB, "ask_owner"] };

test("a level-1 child keeps the sub-agent tools; a level-2 child has none", () => {
  assert.equal(MAX_DEPTH, 2);
  assert.deepEqual(toolsForChild(same(ALL), undefined, 1).active, ["read", "bash", "edit", ...SUBAGENT_TOOLS]);
  assert.deepEqual(toolsForChild(same(ALL), undefined, 1).allowed, ["read", "bash", "edit", ...SUBAGENT_TOOLS]);
  assert.deepEqual(toolsForChild(same(ALL), undefined, 2).active, ["read", "bash", "edit"]);
  assert.deepEqual(toolsForChild(same(ALL), undefined, 2).allowed, ["read", "bash", "edit"]);
});

test("a child gets no sub-agent tools when its parent lacks subagent", () => {
  assert.deepEqual(toolsForChild(same(["read", "bash"]), undefined, 1).allowed, ["read", "bash"]);
});

test("a child gets no sub-agent tools when subagent is registered in its parent but not active", () => {
  const parent = { active: ["read"], registered: ["read", ...SUBAGENT_TOOLS] };
  assert.deepEqual(toolsForChild(parent, undefined, 1), { allowed: ["read"], active: ["read"], unregistered: [] });
  assert.deepEqual(toolsForChild(parent, { tools: ["read", "subagent"] }, 1).allowed, ["read"]);
});

test("a role narrows the parent's tools, and delegates only when it names subagent", () => {
  assert.deepEqual(toolsForChild(same(["read", "bash", "edit", "write", "subagent"]), { tools: ["read", "bash"] }, 1).allowed, ["read", "bash"]);
  assert.deepEqual(toolsForChild(same(ALL), { tools: ["read", "subagent"] }, 1).allowed, ["read", ...SUBAGENT_TOOLS]);
  assert.deepEqual(toolsForChild(same(ALL), { tools: ["read", "subagent"] }, 1).active, ["read", ...SUBAGENT_TOOLS]);
  assert.deepEqual(toolsForChild(same(ALL), { tools: ["read", "subagent"] }, 2).allowed, ["read"]);
});

test("a role gets the tools it names that the parent registered, active in the parent or not", () => {
  const tools = toolsForChild(FRESH_PARENT, RESEARCHER, 1);
  assert.deepEqual(tools.allowed, ["read", "ls", "find", "grep", "bash", ...WEB]);
  assert.deepEqual(tools.active, tools.allowed, "every tool the role gets is active at its start");
  assert.ok(!tools.allowed.includes("web_enable"), "the role does not name the loader");
});

test("a child without a role list may register every parent tool and starts with the parent's active ones", () => {
  const tools = toolsForChild(FRESH_PARENT, undefined, 1);
  assert.deepEqual(tools.active, ["read", "bash", "edit", "write", "web_enable", ...SUBAGENT_TOOLS]);
  assert.deepEqual(tools.allowed, ["read", "bash", "edit", "write", "grep", "find", "ls", "web_enable", ...WEB, ...SUBAGENT_TOOLS]);
  assert.ok(tools.active.every((name) => tools.allowed.includes(name)), "the start set is inside the allowlist");
  assert.deepEqual(tools.unregistered, []);
});

test("a role tool the parent has not registered is reported, not given", () => {
  const tools = toolsForChild(FRESH_PARENT, RESEARCHER, 1);
  assert.deepEqual(tools.unregistered, ["ask_owner"]);
  assert.ok(!tools.allowed.includes("ask_owner"));
  // The sub-agent tools follow the depth rule, so they are never reported as unregistered.
  assert.deepEqual(toolsForChild(same(["read"]), { tools: ["read", "subagent", "nope", "nope"] }, 1).unregistered, ["nope"]);
  assert.deepEqual(toolsForChild(FRESH_PARENT, { tools: ["read", "subagent"] }, 2).unregistered, []);
});

test("the note for unregistered role tools is one line that names them, and empty when there are none", () => {
  const note = unregisteredToolsText("researcher", ["ask_owner", "foo"]);
  assert.equal(note.split("\n").length, 1);
  assert.match(note, /Role "researcher" names tools this session has not registered/);
  assert.match(note, /: ask_owner, foo\.\)$/);
  assert.equal(unregisteredToolsText("researcher", []), "");
});

// A parent with pi-session-search, which a child loads too, a terminal tracker, which it does not
// load, and this extension, which it does not load either.
const OWN = "/repo/pi/extensions/pi-inline-subagents";
const SEARCH = "/home/u/.pi/agent/npm/node_modules/pi-session-search/dist/index.js";
const TRACKER = "/repo/pi/extensions/annotate-session/index.ts";
const REGISTERED: RegisteredTool[] = [
  { name: "read", extensionPath: "builtin:read" },
  { name: "bash", extensionPath: "builtin:bash" },
  { name: "session_search", extensionPath: SEARCH },
  { name: "session_list", extensionPath: SEARCH },
  { name: "session_read", extensionPath: SEARCH },
  { name: "track_terminal", extensionPath: TRACKER },
  { name: "web_search", extensionPath: "/home/u/.pi/agent/npm/node_modules/pi-web-access/index.ts" },
  ...SUBAGENT_TOOLS.map((name) => ({ name, extensionPath: `${OWN}/index.ts` })),
];
const skipped = (p: string) => skipInChild(OWN, p);

test("the tools of an extension a child does not load leave the parent's registered and active sets", () => {
  const parent = loadableTools(["read", "bash", "track_terminal", ...SUBAGENT_TOOLS], REGISTERED, skipped);
  assert.deepEqual(parent.registered, [
    "read",
    "bash",
    "session_search",
    "session_list",
    "session_read",
    "web_search",
    ...SUBAGENT_TOOLS,
  ]);
  assert.deepEqual(parent.active, ["read", "bash", ...SUBAGENT_TOOLS], "the sub-agent tools stay: the child gets them as customTools");
  // An active name with no registered tool is not the rule's business; toolsForChild handles it.
  assert.deepEqual(loadableTools(["read", "ghost"], REGISTERED, skipped).active, ["read", "ghost"]);
});

test("a role tool of an extension a child does not load is reported as unregistered", () => {
  const parent = loadableTools(["read", "bash", "track_terminal", ...SUBAGENT_TOOLS], REGISTERED, skipped);
  const tools = toolsForChild(parent, { tools: ["read", "track_terminal", "web_search", "subagent"] }, 1);
  assert.deepEqual(tools.allowed, ["read", "web_search", ...SUBAGENT_TOOLS]);
  assert.deepEqual(tools.unregistered, ["track_terminal"]);
  // A child without a role list does not start with it, though the parent has it active.
  const plain = toolsForChild(parent, undefined, 1);
  assert.ok(!plain.allowed.includes("track_terminal") && !plain.active.includes("track_terminal"));
  assert.deepEqual(plain.active, ["read", "bash", ...SUBAGENT_TOOLS]);
});

test("a role that names the pi-session-search tools gets them", () => {
  const parent = loadableTools(["read", "bash", "session_search", ...SUBAGENT_TOOLS], REGISTERED, skipped);
  const tools = toolsForChild(parent, { tools: ["read", "session_list", "session_search", "session_read"] }, 1);
  assert.deepEqual(tools.unregistered, []);
  assert.deepEqual(tools.allowed.filter((t) => t.startsWith("session_")), ["session_list", "session_search", "session_read"]);
});

// ── tree ─────────────────────────────────────────────────────────────────────

interface Node extends TreeNode {
  id: string;
  parent?: Node;
  kids: Node[];
  description: string;
  status: string;
}

function node(id: string, parent?: Node, status = "running"): Node {
  const n: Node = { id, parent, kids: [], description: `task ${id}`, status };
  parent?.kids.push(n);
  return n;
}

// main → a1 → (a2 → a4), a3; main → a5
function tree() {
  const a1 = node("a1");
  const a2 = node("a2", a1);
  const a3 = node("a3", a1, "done");
  const a4 = node("a4", a2);
  const a5 = node("a5");
  const records = new Map([a1, a2, a3, a4, a5].map((n) => [n.id, n]));
  return { a1, a2, a3, a4, a5, records };
}
const ids = (list: { id: string }[]) => list.map((n) => n.id);

test("a caller owns only its own children", () => {
  const { a1, a2, a3, a5, records } = tree();
  assert.equal(ownChild(records, undefined, "a1"), a1);
  assert.equal(ownChild(records, a1, "a2"), a2);
  assert.equal(ownChild(records, a1, "a3"), a3);
  assert.equal(ownChild(records, a2, "a3"), undefined, "a sibling's id");
  assert.equal(ownChild(records, a1, "a4"), undefined, "a grandchild's id");
  assert.equal(ownChild(records, a2, "a1"), undefined, "the parent's id");
  assert.equal(ownChild(records, undefined, "a2"), undefined, "the main session's grandchild");
  assert.equal(ownChild(records, a1, "a9"), undefined, "an unknown id");
  assert.equal(ownChild(records, a5, "a2"), undefined, "a cousin");
});

test("the error for a wrong id lists the caller's own children", () => {
  const { a1, records } = tree();
  const text = notOwnChildText(records, a1, "a4");
  assert.match(text, /"a4" is not a sub-agent you started/);
  assert.match(text, /- a2: task a2 \(running\)\n- a3: task a3 \(done\)$/);
  assert.match(notOwnChildText(records, records.get("a4"), "a1"), /\(none\)$/);
});

test("a subtree stops the deepest first", () => {
  const { a1, a5 } = tree();
  assert.deepEqual(ids(subtreeDeepestFirst(a1)), ["a4", "a2", "a3", "a1"]);
  assert.deepEqual(ids(subtreeDeepestFirst(a5)), ["a5"]);
});

test("the lists follow the tree, a kid after its parent", () => {
  const { a1, a2, a3, a4, a5 } = tree();
  assert.deepEqual(ids(treeOrder([a1, a5, a2, a3, a4])), ["a1", "a2", "a4", "a3", "a5"]);
  // A kid whose parent left the list leads its own branch.
  assert.deepEqual(ids(treeOrder([a4, a5])), ["a4", "a5"]);
});

test("every sub-agent is told how to ask and not to start agents from bash; level 2 cannot delegate", () => {
  for (const [depth, delegates] of [[1, true], [1, false], [2, false]] as const) {
    assert.match(subagentPrompt(depth, delegates), /finish with the question as your answer/);
    assert.match(subagentPrompt(depth, delegates), /Never start pi or another agent from bash/);
  }
  assert.match(subagentPrompt(1, true), /only with the subagent tool/);
  assert.match(subagentPrompt(1, true), /level 2 and cannot start sub-agents/);
  assert.match(subagentPrompt(1, true), /Your run stays open until your background sub-agents have answered/);
  assert.match(subagentPrompt(1, true), /Your parent receives only your last message/);
  assert.doesNotMatch(subagentPrompt(1, false), /background sub-agents/);
  assert.match(subagentPrompt(2, false), /You cannot start sub-agents. Do the work yourself/);
});

test("a level-1 sub-agent without the subagent tool is told it cannot start sub-agents", () => {
  // Its role leaves subagent out, or its parent lacks it: toolsForChild gives no sub-agent tools.
  const tools = toolsForChild(same(["read", "bash"]), undefined, 1).allowed;
  const prompt = subagentPrompt(1, tools.includes("subagent"));
  assert.match(prompt, /You cannot start sub-agents/);
  assert.doesNotMatch(prompt, /only with the subagent tool/);
  const narrow = toolsForChild(same(ALL), { tools: ["read"] }, 1).allowed;
  assert.match(subagentPrompt(1, narrow.includes("subagent")), /You cannot start sub-agents/);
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

test("steers are labelled by who sent them", () => {
  assert.equal(withSteers("answer", []), "answer");
  const text = withSteers("answer", [
    { from: "user", text: "look in src" },
    { from: "parent", text: "skip tests" },
  ]);
  assert.equal(
    text,
    "answer\n\n(The user steered this sub-agent directly while it ran:\n- look in src)" +
      "\n\n(It got these messages you sent with subagent_send while it ran:\n- skip tests)",
  );
  assert.doesNotMatch(withSteers("a", [{ from: "parent", text: "x" }]), /user/);
});

test("a result carries the sub-agent's undelivered answers before its own text", () => {
  assert.equal(withEarlierAnswers([], "Continued a3."), "Continued a3.");
  assert.equal(
    withEarlierAnswers(["Background sub-agent a3 finished.\n\nALPHA"], "BETA"),
    "Background sub-agent a3 finished.\n\nALPHA\n\n---\n\nThe result of this call:\n\nBETA",
  );
});

test("a message of answers names the sub-agents still running, and tells a sub-agent when none is left", () => {
  assert.equal(answersText(["A", "B"], ["a7"], true), "A\n\n---\n\nB\n\n---\n\nStill running: a7. Your run stays open until they answer, and your parent receives only your last message.");
  assert.match(answersText(["A"], [], true), /^A\n\n---\n\nAll your background sub-agents have answered\. Your parent receives only your last message/);
  assert.equal(answersText(["A"], ["a7", "a8"], false), "A\n\n---\n\nStill running: a7, a8.");
  assert.equal(answersText(["A"], [], false), "A");
});

test("a wait result gives the answers, then the sub-agents still running and those with nothing to wait for", () => {
  assert.equal(waitText([], [], [], 600), "You have no background sub-agent that runs or has an answer waiting.");
  assert.equal(
    waitText(["a2", "a3", "a4"], [{ id: "a2", text: "A2" }, { id: "a9", text: "A9" }], ["a3"], 30),
    "A2\n\n---\n\nA9\n\n---\n\nStill running after 30 s: a3. The wait does not stop them." +
      "\n\n---\n\nNo answer to wait for from a4: not running in the background, stopped, or the answer already reached you.",
  );
  assert.equal(waitText([], [{ id: "a2", text: "A2" }], [], 600), "A2");
});

test("a run that failed or was stopped is told by who stopped it", () => {
  const run = { id: "a3", role: "scout", description: "find it" };
  assert.equal(childLabel(run), "a3 scout · find it");
  assert.equal(endText({ ...run, status: "failed", error: "boom" }, false), "Sub-agent a3 scout · find it failed: boom");
  assert.equal(
    endText({ ...run, status: "aborted", stoppedBy: "user" }, true),
    "Background sub-agent a3 scout · find it was stopped by the user before it finished. It gave no answer.",
  );
  assert.equal(
    endText({ ...run, status: "aborted", stoppedBy: "parent" }, false),
    "Sub-agent a3 scout · find it was stopped before it finished. It gave no answer.",
  );
});

test("a model is named provider/id, and a lost place is told to the parent", () => {
  assert.equal(modelId({ provider: "go", id: "x-1" }), "go/x-1");
  assert.equal(
    noPlaceText(new Error("could not claim a place in the run limit again: lock")),
    "The sub-agent's run ended, but you could not claim a place in the run limit again: lock. You now run outside the run limit until you end.",
  );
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

test("a child loads pi-session-search, as a local folder or an npm package", () => {
  const own = "/a/pi-inline-subagents";
  assert.equal(skipInChild(own, "/workspace/pi-session-search"), false);
  assert.equal(skipInChild(own, "/workspace/pi-session-search/dist/index.js"), false);
  assert.equal(skipInChild(own, "/home/u/.pi/agent/npm/node_modules/pi-session-search/dist/index.js"), false);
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

test("a place claimed again with its old queuedAt is first in the queue", async () => {
  const root = limitRoot();
  const limit = newLimit(root);
  const running = await enterMany(limit, 5);
  const newer = await limit.enter("scout", "go/x");
  assert.equal(newer.queued, 1);
  const back = await limit.enter("scout", "go/x", newer.queuedAt - 1000);
  assert.equal(back.queued, 1);
  assert.equal(back.queuedAt, newer.queuedAt - 1000);
  await limit.drain();
  assert.equal(newer.queued, 2);
  running[0].release();
  assert.equal(await ready(back), true);
  await limit.drain();
  assert.equal(newer.queued, 1);
  for (const p of [...running.slice(1), back, newer]) p.release();
  assert.deepEqual(folders(root), []);
});

// ── a sub-agent's place across waits (PlaceHolder) ───────────────────────────

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

/** A run limit with no limit, whose claims can be held back, to order a race by hand. */
class FakeLimit implements PlaceSource {
  readonly live = new Set<Place>();
  enters = 0;
  /** When set, a claim waits until open() lets it through. */
  gated = false;
  failNext?: Error;
  private held: (() => void)[] = [];

  enter(_role: string, _model: string, queuedAt = Date.now()): Promise<Place> {
    this.enters++;
    if (this.failNext) {
      const err = this.failNext;
      this.failNext = undefined;
      return Promise.reject(err);
    }
    const make = (): Place => {
      const place: Place = { queuedAt, ready: Promise.resolve(), cancel: () => {}, release: () => void this.live.delete(place) };
      this.live.add(place);
      return place;
    };
    if (!this.gated) return Promise.resolve(make());
    return new Promise((resolve) => this.held.push(() => resolve(make())));
  }

  /** Lets the held claims through. */
  open(): void {
    this.gated = false;
    for (const go of this.held.splice(0)) go();
  }
}

/** A wait the test ends by hand. */
function handWait() {
  let end!: () => void;
  const done = new Promise<void>((resolve) => (end = resolve));
  return { wait: () => done, end };
}

test("a wait that ends while a claim is in flight keeps one place and leaks none", async () => {
  const limit = new FakeLimit();
  const holder = new PlaceHolder(limit, "parent", "go/x", () => {});
  await holder.begin();
  const a = handWait();
  const waitA = holder.whileWaiting(a.wait);
  assert.equal(limit.live.size, 0, "the place goes at the first wait");
  // A ends; its claim back waits in enter.
  limit.gated = true;
  a.end();
  await tick();
  assert.equal(limit.enters, 2);
  // A second wait starts and ends while that claim is still in flight.
  const waitB = holder.whileWaiting(async () => "b");
  await tick();
  limit.open();
  await Promise.all([waitA, waitB]);
  assert.equal(limit.enters, 2, "the second claim saw the place of the first and claimed none");
  assert.equal(limit.live.size, 1);
  assert.equal(holder.holding, true);
  holder.end();
  assert.equal(limit.live.size, 0);
});

test("a claim that comes back while another wait runs gives its place up again", async () => {
  const limit = new FakeLimit();
  const holder = new PlaceHolder(limit, "parent", "go/x", () => {});
  await holder.begin();
  const a = handWait();
  const waitA = holder.whileWaiting(a.wait);
  limit.gated = true;
  a.end();
  await tick();
  const b = handWait();
  const waitB = holder.whileWaiting(b.wait);
  limit.open();
  await waitA;
  assert.equal(limit.live.size, 0, "no place while B waits");
  b.end();
  await waitB;
  assert.equal(limit.live.size, 1);
  holder.end();
  assert.equal(limit.live.size, 0);
});

test("parallel waits give the place up at the first and claim it back after the last", async () => {
  const limit = new FakeLimit();
  const holder = new PlaceHolder(limit, "parent", "go/x", () => {});
  await holder.begin();
  const a = handWait();
  const b = handWait();
  const waits = [holder.whileWaiting(a.wait), holder.whileWaiting(b.wait)];
  a.end();
  await waits[0];
  assert.equal(limit.live.size, 0, "B still waits");
  b.end();
  await waits[1];
  assert.equal(limit.live.size, 1);
  assert.equal(limit.enters, 2);
  holder.end();
});

test("a run stopped while it claims its place holds none", async () => {
  const limit = new FakeLimit();
  const holder = new PlaceHolder(limit, "child", "go/x", () => {});
  limit.gated = true;
  const begun = holder.begin();
  await tick();
  holder.stop();
  limit.open();
  assert.equal(await begun, undefined);
  assert.equal(holder.holding, false);
  assert.equal(limit.live.size, 0);
  await holder.ready();
});

test("a stop while the claim back queues gives the queued place up", async () => {
  const root = limitRoot();
  const limit = newLimit(root);
  const holder = new PlaceHolder(limit, "parent", "go/x", () => {});
  await holder.begin();
  let others: Place[] = [];
  const waited = holder.whileWaiting(async () => {
    others = await enterMany(limit, 5);
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(folders(root).length, 6, "the claim back queues behind the five");
  holder.stop();
  await waited;
  assert.equal(holder.holding, false);
  assert.equal(folders(root).length, 5);
  for (const p of others) p.release();
  assert.deepEqual(folders(root), []);
});

test("a claim back reports its queue place, and that it got the place", async () => {
  const root = limitRoot();
  const limit = newLimit(root);
  const reports: (number | undefined)[] = [];
  const holder = new PlaceHolder(limit, "parent", "go/x", (queued) => reports.push(queued));
  await holder.begin();
  let others: Place[] = [];
  const waited = holder.whileWaiting(async () => {
    others = await enterMany(limit, 5);
  });
  await new Promise((resolve) => setTimeout(resolve, 50));
  others[0].release();
  await waited;
  assert.deepEqual(reports, [1, undefined]);
  // A claim back that does not queue reports too, so the row leaves "waiting for …" at once.
  holder.end();
  await holder.begin();
  others[1].release();
  await holder.whileWaiting(async () => {});
  assert.deepEqual(reports, [1, undefined, undefined]);
  holder.end();
  for (const p of others.slice(2)) p.release();
  assert.deepEqual(folders(root), []);
});

test("a failed claim back is an error of the wait, unless the wait failed itself", async () => {
  const limit = new FakeLimit();
  const holder = new PlaceHolder(limit, "parent", "go/x", () => {});
  await holder.begin();
  limit.failNext = new Error("lock");
  await assert.rejects(holder.whileWaiting(async () => "answer"), /could not claim a place in the run limit again: lock/);
  assert.equal(holder.holding, false);
  limit.failNext = new Error("lock");
  await assert.rejects(
    holder.whileWaiting(async () => {
      throw new Error("the child failed");
    }),
    /the child failed/,
  );
  // The next wait claims normally.
  await holder.whileWaiting(async () => {});
  assert.equal(limit.live.size, 1);
  holder.end();
});

test("a wait of an ended run does not claim a place in the next run", async () => {
  const limit = new FakeLimit();
  const holder = new PlaceHolder(limit, "parent", "go/x", () => {});
  await holder.begin();
  const old = handWait();
  const oldWait = holder.whileWaiting(old.wait);
  holder.end();
  await holder.begin();
  old.end();
  await oldWait;
  assert.equal(limit.live.size, 1, "only the new run's place");
  // The count of the new run's waits is its own.
  await holder.whileWaiting(async () => {});
  assert.equal(limit.live.size, 1);
  holder.end();
  assert.equal(limit.live.size, 0);
});

test("a child without a model takes no place", async () => {
  const limit = new FakeLimit();
  const holder = new PlaceHolder(limit, "child", undefined, () => {});
  assert.equal(await holder.begin(), undefined);
  await holder.whileWaiting(async () => {});
  assert.equal(limit.enters, 0);
});

test("parents that give their place up around their children cannot deadlock the limit", async () => {
  const root = limitRoot();
  // Another process holds 3 of the 5 places for the whole test, so two parents fill the rest.
  for (let i = 0; i < 3; i++) writeJob(root, `other${i}`, { provider: "go" });
  const limit = newLimit(root);
  const finished: string[] = [];
  const kid = async (name: string) => {
    const place = await limit.enter("kid", "go/x");
    assert.equal(await ready(place, 5000), true, `${name} got no place`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    place.release();
    finished.push(name);
  };
  // Each parent runs two children in parallel, as two foreground calls in one message.
  const parent = async (name: string) => {
    const holder = new PlaceHolder(limit, "parent", "go/x", () => {});
    assert.equal(await holder.begin(), undefined);
    await Promise.all([holder.whileWaiting(() => kid(`${name}-k1`)), holder.whileWaiting(() => kid(`${name}-k2`))]);
    await holder.ready();
    assert.equal(holder.holding, true);
    holder.end();
    finished.push(name);
  };
  await Promise.all([parent("p1"), parent("p2")]);
  assert.deepEqual([...finished].sort(), ["p1", "p1-k1", "p1-k2", "p2", "p2-k1", "p2-k2"]);
  assert.deepEqual(folders(root).sort(), ["other0", "other1", "other2"]);
});

// ── session ids of sub-agent sessions ────────────────────────────────────────

test("a sub-agent session id is in the shared set from its mark to its last unmark", () => {
  const set = () => (globalThis as any)[Symbol.for("pi.subagentSessionIds")] as Set<string>;
  markSubagentSession("s1");
  assert.equal(set().has("s1"), true);
  // A continued child: a new session with the same id starts while the old one still ends.
  markSubagentSession("s1");
  unmarkSubagentSession("s1");
  assert.equal(set().has("s1"), true, "the new session keeps the mark");
  unmarkSubagentSession("s1");
  assert.equal(set().has("s1"), false);
  unmarkSubagentSession("never-marked");
  assert.equal(set().has("never-marked"), false);
});

test("isSubagentSession reads the shared set", () => {
  assert.equal(isSubagentSession("s3"), false);
  markSubagentSession("s3");
  assert.equal(isSubagentSession("s3"), true);
  // Another copy of this module marks through the same slot.
  ((globalThis as any)[Symbol.for("pi.subagentSessionIds")] as Set<string>).add("s4");
  assert.equal(isSubagentSession("s4"), true);
  unmarkSubagentSession("s3");
  ((globalThis as any)[Symbol.for("pi.subagentSessionIds")] as Set<string>).delete("s4");
  assert.equal(isSubagentSession("s3"), false);
});
