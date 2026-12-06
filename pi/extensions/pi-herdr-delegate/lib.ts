// Helpers of the delegate extension: roles, the run limit and its queue over
// the job folders, the start sequence, the child command, the result text and
// the pane split. index.ts holds the Pi wiring and the real herdr call; the
// functions here take the job-folder root and the herdr call as arguments.
// Tests: node --test pi/extensions/pi-herdr-delegate/lib.test.ts

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { FIVE_HOUR_S, type LimitState, pct, SEVEN_DAY_S, windowEnded } from "../rate-limit-wait/state.ts";

export interface Role {
	name: string;
	model: string;
	thinking?: string;
	tools?: string[];
	// The model to use instead of `model` while the Anthropic sub has spare capacity.
	spareModel?: string;
}

// The job folders of every pi process on the machine. pi-inline-subagents
// writes a folder here for each of its sub-agents too, so both extensions share
// the places of a provider.
export const JOBS_ROOT = path.join(os.homedir(), ".pi", "agent", "delegate");

export type JobStatus = "queued" | "starting" | "running" | "done" | "failed" | "cancelled";

// The places of one provider, counted over every pi process on the machine: a
// provider limits concurrent use whichever session the agents come from.
// Further tasks wait in the queue of their provider, oldest first.
export const MAX_RUNNING_JOBS = 5;

export function startsNow(taken: number): boolean {
	return taken < MAX_RUNNING_JOBS;
}

// The answer to a task that waits: its place in the queue of its provider, counted from 1.
export function queueNotice(label: string, id: string, place: number, provider: string): string {
	return `Queued ${label} (${id}) at place ${place} in the ${provider} queue: at most ${MAX_RUNNING_JOBS} ${provider} agents run at once over all pi sessions. It starts when its turn comes, and its result arrives as a message.`;
}

// `opencode-go/deepseek-v4.1-flash` → `opencode-go`.
export function providerOf(model: string): string {
	const at = model.indexOf("/");
	return at < 0 ? model : model.slice(0, at);
}

export const readJson = (file: string): any => {
	try {
		return JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return undefined;
	}
};

// Other processes read these files, so they must never see a partial write.
export const writeJson = (file: string, value: unknown): void => {
	const tmp = `${file}.${process.pid}.tmp`;
	fs.writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
	fs.renameSync(tmp, file);
};

// The fields of job.json that the queue reads.
export interface QueueJob {
	id: string;
	dir: string;
	status: JobStatus;
	queuedAt: number;
	role: Role;
	provider?: string;
	// The pi process that owns the job; a job written before this field had none.
	parentPid?: number;
	paneId?: string;
	settled?: boolean;
	// The agent runs inside the pi process of `parentPid` (pi-inline-subagents),
	// so it ends when that process ends.
	inProcess?: boolean;
	// The start time of the `parentPid` process (`processStartTime`), so that a
	// later process with the same pid does not count as the parent.
	parentStartTime?: number;
}

export interface JobEntry {
	dir: string;
	job: QueueJob;
	// The child wrote result.json or exit, or a poll found its pane gone.
	ended: boolean;
}

// Written into a job folder by a poll that finds the pane of the job gone.
export const PANE_GONE_FILE = "pane-gone";

export function markPaneGone(dir: string): void {
	fs.writeFileSync(path.join(dir, PANE_GONE_FILE), `${Date.now()}\n`);
}

// Every job folder under `root`. A job.json that does not parse, for example
// one that another process writes at this moment, is skipped.
export function readJobFolders(root: string): JobEntry[] {
	let names: string[];
	try {
		names = fs.readdirSync(root);
	} catch {
		return [];
	}
	const entries: JobEntry[] = [];
	for (const name of names) {
		const dir = path.join(root, name);
		const job = readJson(path.join(dir, "job.json"));
		if (!job || typeof job !== "object" || typeof job.status !== "string" || !job.id) continue;
		const ended = ["result.json", "exit", PANE_GONE_FILE].some((file) => fs.existsSync(path.join(dir, file)));
		entries.push({ dir, job, ended });
	}
	return entries;
}

export function jobProvider(job: QueueJob): string {
	return job.provider ?? providerOf(job.role?.model ?? "");
}

// EPERM means the process exists under another user. A job with no pid is old
// and counts as alive.
export function pidAlive(pid: number | undefined): boolean {
	if (!pid) return true;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

// Clock ticks after boot, from /proc/<pid>/stat; undefined where there is no /proc.
export function processStartTime(pid: number): number | undefined {
	try {
		const stat = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
		// The command name in parentheses may hold spaces, so count the fields after it.
		const ticks = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[19]);
		return Number.isFinite(ticks) ? ticks : undefined;
	} catch {
		return undefined;
	}
}

// Pids are reused, so a recorded start time must match too.
export function parentAlive(job: QueueJob, alive = pidAlive, startTime = processStartTime): boolean {
	if (!alive(job.parentPid)) return false;
	if (job.parentPid === undefined || job.parentStartTime === undefined) return true;
	const current = startTime(job.parentPid);
	return current === undefined || current === job.parentStartTime;
}

// A running child in a pane holds its place until it ends or its pane is gone,
// even when its parent died. A start, or a child inside its parent's process,
// holds a place only while its parent lives.
export function holdsPlace(entry: JobEntry, alive = pidAlive): boolean {
	if (entry.ended) return false;
	if (entry.job.status === "running") return entry.job.inProcess ? parentAlive(entry.job, alive) : true;
	if (entry.job.status === "starting") return parentAlive(entry.job, alive);
	return false;
}

// A queued job of a dead parent waits for that session to come back, and
// blocks no one until then.
export function waitsInQueue(entry: JobEntry, alive = pidAlive): boolean {
	return entry.job.status === "queued" && parentAlive(entry.job, alive);
}

const queuedBefore = (a: QueueJob, b: QueueJob) => a.queuedAt < b.queuedAt || (a.queuedAt === b.queuedAt && a.id < b.id);

export interface QueueDecision {
	starts: boolean;
	// Its place in the queue of its provider, counted from 1.
	place: number;
}

// A job starts when its provider has a free place and no older job of that
// provider waits, in any process.
export function queueDecision(entries: JobEntry[], job: QueueJob, alive = pidAlive): QueueDecision {
	const provider = jobProvider(job);
	const same = entries.filter((e) => e.job.id !== job.id && jobProvider(e.job) === provider);
	const held = same.filter((e) => holdsPlace(e, alive)).length;
	const ahead = same.filter((e) => waitsInQueue(e, alive) && queuedBefore(e.job, job)).length;
	return { starts: startsNow(held) && ahead === 0, place: ahead + 1 };
}

export const LOCK_FILE = ".queue.lock";
// The work under the lock reads job files and takes milliseconds, so a lock
// this old belongs to a process that died while it held it.
export const LOCK_STALE_MS = 10_000;

export interface LockOptions {
	staleMs?: number;
	retryMs?: number;
	now?: () => number;
}

// Runs `fn` while this process holds the lock file of `root`, made by an
// exclusive create. Another process may break a lock older than `staleMs`.
export async function withQueueLock<T>(root: string, fn: () => T, options: LockOptions = {}): Promise<T> {
	const { staleMs = LOCK_STALE_MS, retryMs = 20, now = Date.now } = options;
	const lock = path.join(root, LOCK_FILE);
	fs.mkdirSync(root, { recursive: true });
	for (;;) {
		try {
			fs.writeFileSync(lock, `${process.pid}\n`, { flag: "wx" });
			break;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
		}
		let age = 0;
		try {
			age = now() - fs.statSync(lock).mtimeMs;
		} catch {
			continue; // released between the create and the stat
		}
		if (age > staleMs) {
			fs.rmSync(lock, { force: true });
			continue;
		}
		await new Promise((resolve) => setTimeout(resolve, retryMs));
	}
	try {
		return fn();
	} finally {
		fs.rmSync(lock, { force: true });
	}
}

// The check and the write of a place, under the lock, so that two processes
// cannot both take the last place. Saves the job as "starting" when it starts,
// or as "queued". A job cancelled while it waited for the lock is not written.
export async function claimPlace(
	root: string,
	job: QueueJob,
	options: { alive?: (pid: number | undefined) => boolean; lock?: LockOptions } = {},
): Promise<QueueDecision> {
	return withQueueLock(
		root,
		() => {
			if (job.settled) return { starts: false, place: 0 };
			const decision = queueDecision(readJobFolders(root), job, options.alive);
			job.status = decision.starts ? "starting" : "queued";
			writeJson(path.join(job.dir, "job.json"), job);
			return decision;
		},
		options.lock,
	);
}

export type Herdr = (...args: string[]) => Promise<unknown>;

export interface StartDeps {
	// Opens the pane of the job and returns its id.
	openPane: (cwd: string) => Promise<string>;
	herdr: Herdr;
	save: (job: QueueJob) => void;
	// Called once the agent runs, never for a cancelled job.
	onRunning: (job: QueueJob) => void;
	now?: () => number;
}

export interface StartJob extends QueueJob {
	label: string;
	cwd: string;
	startedAt?: number;
}

export type StartOutcome = { paneId: string; cancelled?: undefined } | { cancelled: true };

const CANCELLED: StartOutcome = { cancelled: true };

// Opens the pane of a job that holds a place and runs `command` in it. A
// cancel can land at any await: `job.paneId` is set as soon as the pane exists,
// so the cancel closes it, and `job.settled` is checked after each await, so a
// cancelled job is never saved again nor reported as running. A herdr call that
// fails after a cancel ends as the cancel, not as an error.
export async function startSequence(job: StartJob, command: string, deps: StartDeps): Promise<StartOutcome> {
	let paneId: string;
	try {
		paneId = await deps.openPane(job.cwd);
	} catch (error) {
		if (job.settled) return CANCELLED;
		throw error;
	}
	job.paneId = paneId;
	if (job.settled) {
		// The cancel came before the pane existed, so it closed nothing.
		await deps.herdr("pane", "close", paneId).catch(() => {});
		return CANCELLED;
	}
	await deps.herdr("pane", "rename", paneId, job.label).catch(() => {});
	if (job.settled) return CANCELLED;
	// Recorded before the run, so that a restart mid-start cannot start it twice.
	deps.save(job);
	try {
		await deps.herdr("pane", "run", paneId, command);
	} catch (error) {
		if (job.settled) return CANCELLED;
		throw error;
	}
	if (job.settled) return CANCELLED;
	job.status = "running";
	job.startedAt = (deps.now ?? Date.now)();
	deps.save(job);
	deps.onRunning(job);
	return { paneId };
}

// Marks the job cancelled, saves it, and closes its pane when it has one. The
// caller first drops the job from its own queues.
export async function cancelJob(job: QueueJob, deps: { herdr: Herdr; save: (job: QueueJob) => void }): Promise<void> {
	job.settled = true;
	job.status = "cancelled";
	deps.save(job);
	if (job.paneId) await deps.herdr("pane", "close", job.paneId).catch(() => {});
}

const unquote = (value: string) => value.trim().replace(/^["']|["']$/g, "");

// `tools` is a flow array (on one line or over several), a comma list on one
// line, or a YAML block list. Returns null for an unclosed flow array, so that
// a role meant to be read-only never starts with every tool.
function parseTools(lines: string[]): string[] | undefined | null {
	const at = lines.findIndex((line) => line.startsWith("tools:"));
	if (at < 0) return undefined;
	const inline = lines[at].slice("tools:".length).trim();
	const next = lines[at + 1]?.trim() ?? "";
	let items: string[] = [];
	if (inline.startsWith("[") || (!inline && next.startsWith("["))) {
		const rest = lines.slice(at + 1);
		const nextKey = rest.findIndex((line) => /^[A-Za-z_][\w-]*:/.test(line));
		const flow = [inline, ...(nextKey < 0 ? rest : rest.slice(0, nextKey))].join("\n");
		const close = flow.indexOf("]");
		if (close < 0) return null;
		items = flow.slice(flow.indexOf("[") + 1, close).split(",");
	} else if (inline) {
		items = inline.split(",");
	} else {
		for (const line of lines.slice(at + 1)) {
			const item = line.match(/^\s+-\s*(.+)$/);
			if (!item) break;
			items.push(item[1]);
		}
	}
	const tools = items.map(unquote).filter(Boolean);
	return tools.length ? tools : undefined;
}

// A role file is Markdown with YAML-like frontmatter. Only `name`, `model`,
// `thinking`, `tools` and `spare_model` are read; other keys and the body are ignored, so the
// pi-herdsman definition files in the same folders stay valid.
export function parseRole(text: string): Role | null {
	const frontmatter = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
	if (!frontmatter) return null;
	const lines = frontmatter[1].split(/\r?\n/);
	const scalar = (key: string) => {
		const line = lines.find((l) => l.startsWith(`${key}:`));
		return line ? unquote(line.slice(key.length + 1)) || undefined : undefined;
	};
	const name = scalar("name");
	const model = scalar("model");
	const tools = parseTools(lines);
	if (!name || !model || tools === null) return null;
	const role: Role = { name, model };
	const thinking = scalar("thinking");
	if (thinking) role.thinking = thinking;
	if (tools) role.tools = tools;
	const spareModel = scalar("spare_model");
	if (spareModel) role.spareModel = spareModel;
	return role;
}

// Room the 5h window keeps for the main session: the spare model is used only
// while 5h utilization is this far below the part of the window that has passed.
export const SPARE_MARGIN = 0.2;
// Older data says nothing about a 5h window that is still running.
export const SPARE_MAX_AGE_S = 30 * 60;

export interface ModelPick {
	model: string;
	spare: boolean;
	reason: string;
}

// Unused 5h capacity is lost at the reset. The spare model takes it when both
// windows are under pace: utilization below the part of the window that has passed
// (minus SPARE_MARGIN for the 5h window), so the 7d budget is not spent early.
export function pickModel(role: Role, state: LimitState | undefined, nowS: number): ModelPick {
	const base = (reason: string): ModelPick => ({ model: role.model, spare: false, reason });
	if (!role.spareModel) return base("no spare model");
	if (!state) return base("no rate-limit data");

	let five = "5h window not started";
	if (!windowEnded(state.fiveReset, nowS)) {
		if (state.fiveReset === undefined) return base("5h reset unknown");
		if (nowS - state.capturedAt > SPARE_MAX_AGE_S) return base("rate-limit data is stale");
		const used = state.fiveUtil ?? 1;
		const passed = 1 - (state.fiveReset - nowS) / FIVE_HOUR_S;
		five = `5h ${pct(used)} used, ${pct(passed)} passed`;
		if (state.fiveStatus === "rejected" || used >= passed - SPARE_MARGIN) return base(`${five}: no spare`);
	}

	let seven = "7d window not started";
	if (!windowEnded(state.sevenReset, nowS)) {
		if (state.sevenReset === undefined) return base("7d reset unknown");
		const used = state.sevenUtil ?? 1;
		const passed = 1 - (state.sevenReset - nowS) / SEVEN_DAY_S;
		seven = `7d ${pct(used)} used, ${pct(passed)} passed`;
		if (state.sevenStatus === "rejected" || used >= passed) return base(`${seven}: over pace`);
	}

	return { model: role.spareModel, spare: true, reason: `${five}; ${seven}` };
}

// Later sources win, so a project role overrides a global role of the same name.
export function mergeRoles(sources: string[][]): Map<string, Role> {
	const roles = new Map<string, Role>();
	for (const texts of sources) {
		for (const text of texts) {
			const role = parseRole(text);
			if (role) roles.set(role.name, role);
		}
	}
	return roles;
}

export function modelLabel(role: Role): string {
	return role.thinking ? `${role.model}:${role.thinking}` : role.model;
}

export function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

// Orchestration tools of other installed packages. A child must not delegate.
export const CHILD_EXCLUDED_TOOLS = [
	"list_agents",
	"delegate_agent",
	"continue_agent",
	"steer_agent",
	"interrupt_agent",
	"reply_agent",
	"close_agent",
	"inspect_agent",
	"read_agent_transcript",
	"message_supervisor",
	"list_peers",
	"message_peer",
];

export interface ChildLaunch {
	jobDir: string;
	role: Role;
	sessionId: string;
	resume: boolean;
	sessionName: string;
	taskFile: string;
}

// The shell line that runs in the child pane. A clean exit closes the shell
// and so the pane; a crash leaves the pane open for inspection.
export function childCommand(launch: ChildLaunch): string {
	const args = [
		"pi",
		"--model",
		shellQuote(launch.role.model),
		launch.resume ? "--session" : "--session-id",
		shellQuote(launch.sessionId),
		"--exclude-tools",
		shellQuote(CHILD_EXCLUDED_TOOLS.join(",")),
	];
	if (launch.role.thinking) args.push("--thinking", shellQuote(launch.role.thinking));
	if (launch.role.tools?.length) args.push("--tools", shellQuote(launch.role.tools.join(",")));
	if (!launch.resume) args.push("--name", shellQuote(launch.sessionName));
	args.push(shellQuote(`@${launch.taskFile}`));
	const exitFile = shellQuote(`${launch.jobDir}/exit`);
	// A child reports to the agent that delegated it, never to the person, so it
	// gets no Plannotator Inbox tool. The env var wins over ~/.plannotator/config.json.
	// A child keeps the 5-minute prompt cache even when the shell exports
	// PI_CACHE_RETENTION=long for the main agent: it has no long pauses, so the
	// dearer 1-hour cache write never pays for itself. Pi reads only "long".
	return `PI_DELEGATE_JOB=${shellQuote(launch.jobDir)} PLANNOTATOR_INBOX_TOOL=0 PI_CACHE_RETENTION=short ${args.join(" ")}; code=$?; echo $code > ${exitFile}; [ $code -eq 0 ] && exit`;
}

export function taskText(task: string, files: string[] | undefined): string {
	const parts = [task.trim()];
	if (files?.length) parts.push(`Files to read first:\n${files.map((f) => `- ${f}`).join("\n")}`);
	parts.push("Your last message is returned to the agent that delegated this task, and this session then ends.");
	return parts.join("\n\n");
}

export interface RunSummary {
	text: string;
	stopReason?: string;
	turns: number;
	peakContext: number;
	outputTokens: number;
	cost: number;
}

interface EntryLike {
	type?: string;
	message?: {
		role?: string;
		content?: unknown;
		stopReason?: string;
		usage?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number; cost?: { total?: number } };
	};
}

function assistantText(content: unknown): string {
	if (typeof content === "string") return content.trim();
	if (!Array.isArray(content)) return "";
	return content
		.filter((part) => part?.type === "text")
		.map((part) => part.text ?? "")
		.join("\n")
		.trim();
}

// Summarizes the entries from `fromIndex` on, so that a resumed session
// reports only its new run.
export function summarizeEntries(entries: EntryLike[], fromIndex = 0): RunSummary {
	const summary: RunSummary = { text: "", turns: 0, peakContext: 0, outputTokens: 0, cost: 0 };
	for (const entry of entries.slice(fromIndex)) {
		const message = entry.message;
		if (entry.type !== "message" || message?.role !== "assistant") continue;
		summary.turns++;
		const usage = message.usage ?? {};
		const context = (usage.input ?? 0) + (usage.cacheRead ?? 0) + (usage.cacheWrite ?? 0);
		summary.peakContext = Math.max(summary.peakContext, context);
		summary.outputTokens += usage.output ?? 0;
		summary.cost += usage.cost?.total ?? 0;
		const text = assistantText(message.content);
		if (text) summary.text = text;
		summary.stopReason = message.stopReason;
	}
	return summary;
}

export interface JobInfo {
	id: string;
	label: string;
	role: Role;
	sessionId: string;
	startedAt: number;
}

export interface ChildResult extends RunSummary {
	sessionFile?: string;
	finishedAt: number;
}

// A run that ended on a model error has no trustworthy last message.
export function resultStatus(result: ChildResult): JobStatus {
	return result.stopReason === "error" ? "failed" : "done";
}

export function formatResult(job: JobInfo, result: ChildResult, resultFile: string, maxChars = 20000): string {
	const minutes = ((result.finishedAt - job.startedAt) / 60000).toFixed(1);
	const heading = resultStatus(result) === "failed" ? "Delegate failed (model error)" : "Delegate result";
	let text = result.text || "(the agent ended without a text message)";
	if (text.length > maxChars) text = `${text.slice(0, maxChars)}\n\n[truncated; full result in ${resultFile}]`;
	return [
		`${heading} · ${job.label} (${job.id}) · role ${job.role.name} · ${modelLabel(job.role)}`,
		`${minutes} min · ${result.turns} turns · peak context ${Math.round(result.peakContext / 1000)}k · ` +
			`output ${Math.round(result.outputTokens / 1000)}k · $${result.cost.toFixed(3)} · ended: ${result.stopReason ?? "?"}`,
		`Session ${job.sessionId}`,
		"",
		text,
	].join("\n");
}

export interface PaneRect {
	pane_id: string;
	rect: { width: number; height: number };
}

// A terminal cell is about twice as tall as it is wide, so a pane at least
// twice as wide as it is tall splits to the right.
export function pickSplit(panes: PaneRect[]): { paneId: string; direction: "right" | "down" } | null {
	if (!panes.length) return null;
	const largest = panes.reduce((a, b) => (b.rect.width * b.rect.height > a.rect.width * a.rect.height ? b : a));
	return { paneId: largest.pane_id, direction: largest.rect.width >= 2 * largest.rect.height ? "right" : "down" };
}
