// Unit tests for the delegate helpers. Run with:
// node --test pi/extensions/pi-herdr-delegate/lib.test.ts

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
	cancelJob,
	childCommand,
	claimPlace,
	formatResult,
	LOCK_FILE,
	markPaneGone,
	parentAlive,
	processStartTime,
	providerOf,
	queueDecision,
	readJobFolders,
	startSequence,
	withQueueLock,
	mergeRoles,
	parseRole,
	pickModel,
	pickSplit,
	queueNotice,
	resultStatus,
	startsNow,
	summarizeEntries,
	taskText,
} from "./lib.ts";

test("parseRole reads model, thinking and a one-line tools array", () => {
	const role = parseRole(
		'---\nname: reviewer\nmodel: anthropic/claude-opus-5-5\nthinking: high\ntools: ["read", "ls", "bash"]\nextensions: ["/x"]\n---\n',
	);
	assert.deepEqual(role, {
		name: "reviewer",
		model: "anthropic/claude-opus-5-5",
		thinking: "high",
		tools: ["read", "ls", "bash"],
	});
});

test("parseRole reads a tools array over several lines", () => {
	const role = parseRole(
		'---\nname: researcher\nmodel: m/x\nthinking: high\ntools:\n  [\n    "read",\n    "web_search",\n  ]\n---\n',
	);
	assert.deepEqual(role?.tools, ["read", "web_search"]);
});

test("parseRole leaves tools unset when the file has none", () => {
	const role = parseRole("---\nname: implementer\nmodel: m/x\n---\nbody");
	assert.equal(role?.tools, undefined);
	assert.equal(role?.thinking, undefined);
});

test("parseRole reads a YAML block list and a comma list", () => {
	assert.deepEqual(parseRole("---\nname: a\nmodel: m/x\ntools:\n  - read\n  - 'bash'\nthinking: low\n---")?.tools, ["read", "bash"]);
	assert.deepEqual(parseRole("---\nname: a\nmodel: m/x\ntools: read, bash\n---")?.tools, ["read", "bash"]);
});

test("parseRole does not take the next key for a tool when tools is empty", () => {
	const role = parseRole("---\nname: a\nmodel: m/x\ntools:\nthinking: high\n---");
	assert.equal(role?.tools, undefined);
	assert.equal(role?.thinking, "high");
});

test("parseRole rejects a role whose tools array is not closed", () => {
	assert.equal(parseRole('---\nname: a\nmodel: m/x\ntools: ["read", "bash"\nextensions: ["/x"]\n---'), null);
});

test("parseRole rejects a file with no model", () => {
	assert.equal(parseRole("---\nname: scout\n---\n"), null);
	assert.equal(parseRole("no frontmatter"), null);
});

test("mergeRoles lets a later source override a role of the same name", () => {
	const roles = mergeRoles([["---\nname: a\nmodel: global/x\n---"], ["---\nname: a\nmodel: project/y\n---"]]);
	assert.equal(roles.get("a")?.model, "project/y");
});

test("childCommand starts a new session and closes the pane only on a clean exit", () => {
	const cmd = childCommand({
		jobDir: "/j/1",
		role: { name: "scout", model: "m/x", thinking: "low", tools: ["read", "bash"] },
		sessionId: "abc",
		resume: false,
		sessionName: "delegate · scout · it's",
		taskFile: "/j/1/task.md",
	});
	assert.match(
		cmd,
		/^PI_DELEGATE_JOB='\/j\/1' PLANNOTATOR_INBOX_TOOL=0 PI_CACHE_RETENTION=short pi --model 'm\/x' --session-id 'abc'/,
	);
	assert.match(cmd, /--thinking 'low' --tools 'read,bash' --name 'delegate · scout · it'\\''s' '@\/j\/1\/task.md'/);
	assert.match(cmd, /; code=\$\?; echo \$code > '\/j\/1\/exit'; \[ \$code -eq 0 \] && exit$/);
});

test("childCommand resumes with --session and keeps the old name", () => {
	const cmd = childCommand({
		jobDir: "/j",
		role: { name: "i", model: "m/x" },
		sessionId: "abc",
		resume: true,
		sessionName: "n",
		taskFile: "/j/t.md",
	});
	assert.match(cmd, /--session 'abc'/);
	assert.doesNotMatch(cmd, /--name|--session-id|--thinking|--tools /);
});

test("taskText lists the files and says the last message is returned", () => {
	const text = taskText("  Do X.  ", ["a.md", "b.md"]);
	assert.match(text, /^Do X\.\n\nFiles to read first:\n- a\.md\n- b\.md\n\n/);
	assert.match(text, /\n\nYour last message is returned to the agent that delegated this task, and this session then ends\.$/);
});

test("summarizeEntries takes the last assistant text and the peak context", () => {
	const entry = (text: string, input: number, cacheRead: number) => ({
		type: "message",
		message: {
			role: "assistant",
			content: [{ type: "thinking" }, { type: "text", text }],
			stopReason: "stop",
			usage: { input, cacheRead, output: 10, cost: { total: 0.5 } },
		},
	});
	const summary = summarizeEntries([
		entry("first", 100, 900),
		{ type: "message", message: { role: "user", content: "x" } },
		entry("", 50, 2000),
		entry("last", 10, 1500),
	]);
	assert.equal(summary.text, "last");
	assert.equal(summary.turns, 3);
	assert.equal(summary.peakContext, 2050);
	assert.equal(summary.outputTokens, 30);
	assert.equal(summary.cost, 1.5);
});

test("summarizeEntries counts only the entries of the resumed run", () => {
	const entry = (text: string) => ({ type: "message", message: { role: "assistant", content: text, usage: { input: 5 } } });
	const summary = summarizeEntries([entry("old run"), entry("new run"), entry("")], 1);
	assert.equal(summary.text, "new run");
	assert.equal(summary.turns, 2);
	assert.equal(summarizeEntries([entry("old run"), entry("")], 1).text, "");
});

test("a run that ended on a model error is a failed result", () => {
	const result = { text: "mid-run note", turns: 3, peakContext: 0, outputTokens: 0, cost: 0, finishedAt: 0 };
	assert.equal(resultStatus({ ...result, stopReason: "error" }), "failed");
	assert.equal(resultStatus({ ...result, stopReason: "stop" }), "done");
	const job = { id: "j", label: "l", role: { name: "r", model: "m" }, sessionId: "s", startedAt: 0 };
	assert.match(formatResult(job, { ...result, stopReason: "error" }, "/r"), /^Delegate failed \(model error\)/);
});

test("formatResult truncates a long result and names the full file", () => {
	const text = formatResult(
		{ id: "j1", label: "c5", role: { name: "implementer", model: "m/x", thinking: "high" }, sessionId: "s1", startedAt: 0 },
		{ text: "y".repeat(50), turns: 4, peakContext: 41000, outputTokens: 2500, cost: 0.0123, stopReason: "stop", finishedAt: 90000 },
		"/j/result.json",
		20,
	);
	assert.match(text, /^Delegate result · c5 \(j1\) · role implementer · m\/x:high\n1\.5 min · 4 turns · peak context 41k · output 3k · \$0\.012 · ended: stop\nSession s1\n/);
	assert.match(text, /y{20}\n\n\[truncated; full result in \/j\/result\.json\]$/);
});

test("pickSplit splits the largest pane along its long side", () => {
	assert.deepEqual(
		pickSplit([
			{ pane_id: "a", rect: { width: 80, height: 40 } },
			{ pane_id: "b", rect: { width: 174, height: 43 } },
		]),
		{ paneId: "b", direction: "right" },
	);
	assert.deepEqual(pickSplit([{ pane_id: "a", rect: { width: 80, height: 43 } }]), { paneId: "a", direction: "down" });
	assert.equal(pickSplit([]), null);
});

test("parseRole reads spare_model", () => {
	const role = parseRole("---\nname: implementer\nmodel: go/x\nspare_model: anthropic/s\n---\n");
	assert.equal(role?.spareModel, "anthropic/s");
});

const spareRole = { name: "implementer", model: "go/x", spareModel: "anthropic/s" };
const NOW = 1_000_000;
// 5h window 80% passed, 7d window 90% passed.
const limits = (fiveUtil: number, sevenUtil: number, extra = {}) => ({
	capturedAt: NOW - 60,
	fiveReset: NOW + 3600,
	fiveUtil,
	fiveStatus: "allowed",
	sevenReset: NOW + 0.1 * 7 * 86400,
	sevenUtil,
	sevenStatus: "allowed",
	...extra,
});

test("pickModel uses the spare model when both windows are under pace", () => {
	const pick = pickModel(spareRole, limits(0.5, 0.6), NOW);
	assert.equal(pick.model, "anthropic/s");
	assert.equal(pick.spare, true);
});

test("pickModel keeps the base model inside the 5h margin", () => {
	// 80% passed - 20% margin = 60%.
	assert.equal(pickModel(spareRole, limits(0.61, 0.6), NOW).model, "go/x");
	assert.equal(pickModel(spareRole, limits(0.59, 0.6), NOW).model, "anthropic/s");
});

test("pickModel keeps the base model when the 7d window is over pace", () => {
	assert.equal(pickModel(spareRole, limits(0.1, 0.95), NOW).model, "go/x");
});

test("pickModel keeps the base model on rejected status", () => {
	assert.equal(pickModel(spareRole, limits(0.1, 0.5, { fiveStatus: "rejected" }), NOW).model, "go/x");
	assert.equal(pickModel(spareRole, limits(0.1, 0.5, { sevenStatus: "rejected" }), NOW).model, "go/x");
});

test("pickModel keeps the base model on stale data of a running 5h window", () => {
	assert.equal(pickModel(spareRole, limits(0.1, 0.5, { capturedAt: NOW - 3600 }), NOW).model, "go/x");
});

test("pickModel treats an ended 5h window as empty, even with old data", () => {
	const state = limits(0.99, 0.5, { capturedAt: NOW - 20000, fiveReset: NOW - 10 });
	assert.equal(pickModel(spareRole, state, NOW).model, "anthropic/s");
});

test("pickModel keeps the base model without data or without a spare model", () => {
	assert.equal(pickModel(spareRole, undefined, NOW).model, "go/x");
	assert.equal(pickModel({ name: "scout", model: "go/x" }, limits(0, 0), NOW).spare, false);
});

test("pickModel keeps the base model when the 5h reset time is unknown", () => {
	// A state with no 5h reset says nothing about the 5h window, so the spare
	// model has no proven room.
	assert.equal(pickModel(spareRole, limits(0.5, 0.6, { fiveReset: undefined }), NOW).model, "go/x");
});

test("startsNow holds five agents and queues the rest", () => {
	assert.equal(startsNow(0), true);
	assert.equal(startsNow(4), true);
	assert.equal(startsNow(5), false);
	assert.equal(startsNow(6), false);
});

test("queueNotice names the place in the queue of the provider", () => {
	const text = queueNotice("scout-a1b2", "a1b2", 2, "opencode-go");
	assert.match(text, /^Queued scout-a1b2 \(a1b2\) at place 2 in the opencode-go queue: at most 5 opencode-go agents run at once over all pi sessions\./);
	assert.match(text, /its result arrives as a message\.$/);
});

test("providerOf takes the part of the model before the slash", () => {
	assert.equal(providerOf("opencode-go/deepseek-v4.1-flash"), "opencode-go");
	assert.equal(providerOf("anthropic/claude-opus-5-5"), "anthropic");
	assert.equal(providerOf("local"), "local");
});

// --- The queue over the job folders -------------------------------------

const tempRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), "delegate-test-"));
const LIVE = 100;
const DEAD = 200;
const alive = (pid?: number) => pid !== DEAD;

// Writes a job folder as a parent of another pi process would.
function writeJob(root: string, id: string, fields: Record<string, unknown>, files: string[] = []) {
	const dir = path.join(root, id);
	fs.mkdirSync(dir, { recursive: true });
	const job = { id, dir, status: "running", queuedAt: 1, role: { name: "scout", model: "go/x" }, parentPid: LIVE, ...fields };
	fs.writeFileSync(path.join(dir, "job.json"), JSON.stringify(job));
	for (const file of files) fs.writeFileSync(path.join(dir, file), "0\n");
	return job;
}

const newJob = (root: string, id: string, fields: Record<string, unknown> = {}) => {
	const dir = path.join(root, id);
	fs.mkdirSync(dir, { recursive: true });
	return { id, dir, status: "queued" as const, queuedAt: 50, role: { name: "scout", model: "go/x" }, parentPid: LIVE, ...fields };
};

const statusOnDisk = (job: { dir: string }) => JSON.parse(fs.readFileSync(path.join(job.dir, "job.json"), "utf8")).status;

test("the count covers the job folders of two parents", async () => {
	const root = tempRoot();
	for (let i = 0; i < 3; i++) writeJob(root, `a${i}`, { parentSessionId: "A", parentPid: 101 });
	for (let i = 0; i < 2; i++) writeJob(root, `b${i}`, { parentSessionId: "B", parentPid: 102, status: i ? "starting" : "running" });
	const job = newJob(root, "new");
	assert.deepEqual(await claimPlace(root, job, { alive }), { starts: false, place: 1 });
	assert.equal(statusOnDisk(job), "queued");
	// One holder ends: its exit file frees the place.
	fs.writeFileSync(path.join(root, "a0", "exit"), "0\n");
	assert.deepEqual(await claimPlace(root, job, { alive }), { starts: true, place: 1 });
	assert.equal(statusOnDisk(job), "starting");
});

test("two providers do not block each other", async () => {
	const root = tempRoot();
	for (let i = 0; i < 5; i++) writeJob(root, `go${i}`, { role: { name: "scout", model: "opencode-go/x" } });
	writeJob(root, "wait", { status: "queued", queuedAt: 1, role: { name: "scout", model: "opencode-go/x" } });
	const other = newJob(root, "ant", { role: { name: "reviewer", model: "anthropic/opus" } });
	assert.equal((await claimPlace(root, other, { alive })).starts, true);
	const same = newJob(root, "go-new", { role: { name: "scout", model: "opencode-go/y" } });
	assert.deepEqual(await claimPlace(root, same, { alive }), { starts: false, place: 2 });
});

test("a dead holder frees its place", async () => {
	const root = tempRoot();
	writeJob(root, "gone", {}, ["pane-gone"]);
	writeJob(root, "result", {}, ["result.json"]);
	writeJob(root, "orphan-start", { status: "starting", parentPid: DEAD });
	writeJob(root, "orphan-queued", { status: "queued", parentPid: DEAD, queuedAt: 0 });
	for (let i = 0; i < 4; i++) writeJob(root, `live${i}`, {});
	// A running child keeps its place when only its parent died.
	writeJob(root, "child-of-dead", { parentPid: DEAD });
	const job = newJob(root, "new");
	assert.deepEqual(await claimPlace(root, job, { alive }), { starts: false, place: 1 });
	markPaneGone(path.join(root, "child-of-dead"));
	assert.deepEqual(await claimPlace(root, job, { alive }), { starts: true, place: 1 });
});

test("a running agent inside a dead parent's process frees its place", async () => {
	const root = tempRoot();
	for (let i = 0; i < 4; i++) writeJob(root, `live${i}`, {});
	writeJob(root, "inline-dead", { parentPid: DEAD, inProcess: true });
	const job = newJob(root, "new");
	assert.deepEqual(await claimPlace(root, job, { alive }), { starts: true, place: 1 });
	writeJob(root, "inline-live", { inProcess: true });
	assert.deepEqual(await claimPlace(root, newJob(root, "next"), { alive }), { starts: false, place: 1 });
});

test("a parent whose pid a later process took is not alive", () => {
	const job = { id: "j", dir: "/x", status: "running" as const, queuedAt: 1, role: { name: "s", model: "go/x" }, parentPid: LIVE };
	const startTime = () => 42;
	assert.equal(parentAlive({ ...job, parentStartTime: 42 }, alive, startTime), true);
	assert.equal(parentAlive({ ...job, parentStartTime: 41 }, alive, startTime), false);
	assert.equal(parentAlive(job, alive, startTime), true);
	assert.equal(parentAlive({ ...job, parentStartTime: 41 }, alive, () => undefined), true);
	assert.equal(parentAlive({ ...job, parentPid: DEAD, parentStartTime: 42 }, alive, startTime), false);
});

test("processStartTime reads this process and nothing for a missing one", () => {
	assert.equal(typeof processStartTime(process.pid), process.platform === "linux" ? "number" : "undefined");
	assert.equal(processStartTime(2 ** 30), undefined);
});

test("the oldest queued job of a provider starts first, across parents", async () => {
	const root = tempRoot();
	for (let i = 0; i < 4; i++) writeJob(root, `run${i}`, {});
	writeJob(root, "older-of-B", { status: "queued", queuedAt: 10, parentSessionId: "B", parentPid: 102 });
	const mine = newJob(root, "mine", { queuedAt: 20, parentSessionId: "A" });
	// A place is free, but parent B's job asked first.
	assert.deepEqual(await claimPlace(root, mine, { alive }), { starts: false, place: 2 });
	const entries = readJobFolders(root);
	const older = entries.find((e) => e.job.id === "older-of-B")!.job;
	assert.deepEqual(queueDecision(entries, older, alive), { starts: true, place: 1 });
	// Once B's job starts, the place is gone and A's job is first in line.
	writeJob(root, "older-of-B", { status: "starting", queuedAt: 10, parentPid: 102 });
	assert.deepEqual(await claimPlace(root, mine, { alive }), { starts: false, place: 1 });
});

test("a job.json that does not parse is skipped for the count", async () => {
	const root = tempRoot();
	for (let i = 0; i < 4; i++) writeJob(root, `run${i}`, {});
	fs.mkdirSync(path.join(root, "half"));
	fs.writeFileSync(path.join(root, "half", "job.json"), '{"id": "half", "status": "runn');
	fs.mkdirSync(path.join(root, "empty"));
	fs.writeFileSync(path.join(root, LOCK_FILE + ".x"), "");
	assert.equal(readJobFolders(root).length, 4);
	assert.equal((await claimPlace(root, newJob(root, "new"), { alive })).starts, true);
});

test("a stale lock is broken, and a fresh one is waited for", async () => {
	const root = tempRoot();
	const lock = path.join(root, LOCK_FILE);
	fs.writeFileSync(lock, "999\n");
	const old = (Date.now() - 60_000) / 1000;
	fs.utimesSync(lock, old, old);
	assert.equal(await withQueueLock(root, () => "ran", { staleMs: 10_000 }), "ran");
	assert.equal(fs.existsSync(lock), false);

	fs.writeFileSync(lock, "998\n");
	let ran = false;
	const waiting = withQueueLock(root, () => (ran = true), { retryMs: 5 });
	await new Promise((resolve) => setTimeout(resolve, 30));
	assert.equal(ran, false);
	fs.rmSync(lock);
	await waiting;
	assert.equal(ran, true);
});

test("the lock is released when the work under it throws", async () => {
	const root = tempRoot();
	await assert.rejects(withQueueLock(root, () => {
		throw new Error("boom");
	}));
	assert.equal(fs.existsSync(path.join(root, LOCK_FILE)), false);
});

test("a job cancelled while it waits for the lock is not written", async () => {
	const root = tempRoot();
	const job = { ...newJob(root, "c"), settled: true, status: "cancelled" as const };
	await claimPlace(root, job, { alive });
	assert.equal(fs.existsSync(path.join(job.dir, "job.json")), false);
});

// --- The start sequence ---------------------------------------------------

// A herdr fake whose calls can be held, so a cancel can land at each await.
function fakeHerdr(root: string) {
	const calls: string[][] = [];
	const holds = new Map<string, { at: Promise<void>; release: () => void }>();
	const failures = new Set<string>();
	const hold = (name: string) => {
		let release!: () => void;
		const at = new Promise<void>((resolve) => (release = resolve));
		holds.set(name, { at, release });
		return release;
	};
	// Resolves once the named call is reached.
	const reached = new Map<string, () => void>();
	const reach = (name: string) => new Promise<void>((resolve) => reached.set(name, resolve));
	const step = async (name: string) => {
		reached.get(name)?.();
		await holds.get(name)?.at;
		if (failures.has(name)) throw new Error(`${name} failed`);
	};
	const job = { ...newJob(root, "s"), status: "starting" as const, label: "l", cwd: "/w" } as any;
	const running: unknown[] = [];
	const deps = {
		openPane: async () => {
			calls.push(["open"]);
			await step("open");
			return "p1";
		},
		herdr: async (...args: string[]) => {
			calls.push(args);
			await step(args[1]);
		},
		save: (j: any) => fs.writeFileSync(path.join(j.dir, "job.json"), JSON.stringify(j)),
		onRunning: (j: unknown) => running.push(j),
		now: () => 7,
	};
	const cancel = () => cancelJob(job, deps);
	const closed = () => calls.filter((c) => c[1] === "close").map((c) => c[2]);
	const ran = () => calls.some((c) => c[1] === "run");
	return { job, deps, calls, hold, reach, failures, cancel, closed, ran, running };
}

// After a cancel: no agent runs (it never ran, or its pane closed), the job is
// cancelled on disk, so it holds no place, and it never reached the running set.
function assertCancelledClean(f: ReturnType<typeof fakeHerdr>, outcome: unknown) {
	assert.deepEqual(outcome, { cancelled: true });
	assert.deepEqual(f.closed(), ["p1"]);
	assert.equal(statusOnDisk(f.job), "cancelled");
	assert.equal(f.running.length, 0);
}

test("startSequence runs the agent and reports it running", async () => {
	const root = tempRoot();
	const f = fakeHerdr(root);
	const outcome = await startSequence(f.job, "cmd", f.deps);
	assert.deepEqual(outcome, { paneId: "p1" });
	assert.deepEqual(f.calls, [["open"], ["pane", "rename", "p1", "l"], ["pane", "run", "p1", "cmd"]]);
	assert.equal(statusOnDisk(f.job), "running");
	assert.equal(f.job.startedAt, 7);
	assert.equal(f.running.length, 1);
});

test("a cancel before the rename (while the pane opens) closes the new pane", async () => {
	const root = tempRoot();
	const f = fakeHerdr(root);
	const release = f.hold("open");
	const reached = f.reach("open");
	const start = startSequence(f.job, "cmd", f.deps);
	await reached;
	await f.cancel(); // no pane yet, so the cancel closes nothing
	assert.deepEqual(f.closed(), []);
	release();
	assertCancelledClean(f, await start);
	assert.equal(f.ran(), false);
});

test("a cancel between the rename and the run closes the pane and runs nothing", async () => {
	const root = tempRoot();
	const f = fakeHerdr(root);
	const release = f.hold("rename");
	const reached = f.reach("rename");
	const start = startSequence(f.job, "cmd", f.deps);
	await reached;
	await f.cancel();
	release();
	assertCancelledClean(f, await start);
	assert.equal(f.ran(), false);
});

test("a cancel during the run closes the pane and does not report it running", async () => {
	const root = tempRoot();
	const f = fakeHerdr(root);
	const release = f.hold("run");
	const reached = f.reach("run");
	const start = startSequence(f.job, "cmd", f.deps);
	await reached;
	await f.cancel();
	release();
	assertCancelledClean(f, await start);
});

test("a cancel after the run leaves the job cancelled with its pane closed", async () => {
	const root = tempRoot();
	const f = fakeHerdr(root);
	await startSequence(f.job, "cmd", f.deps);
	await f.cancel();
	assert.deepEqual(f.closed(), ["p1"]);
	assert.equal(statusOnDisk(f.job), "cancelled");
});

test("a herdr call that fails after a cancel ends as the cancel, not as an error", async () => {
	const root = tempRoot();
	for (const failing of ["open", "run"]) {
		const f = fakeHerdr(root);
		f.failures.add(failing);
		const release = f.hold(failing);
		const reached = f.reach(failing);
		const start = startSequence(f.job, "cmd", f.deps);
		await reached;
		await f.cancel();
		release();
		assert.deepEqual(await start, { cancelled: true });
		assert.equal(statusOnDisk(f.job), "cancelled");
	}
});

test("a herdr run that fails without a cancel throws", async () => {
	const root = tempRoot();
	const f = fakeHerdr(root);
	f.failures.add("run");
	await assert.rejects(startSequence(f.job, "cmd", f.deps), /run failed/);
	assert.equal(f.running.length, 0);
});
