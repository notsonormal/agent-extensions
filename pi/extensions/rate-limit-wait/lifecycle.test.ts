// The wait paths in a real pi session: pi's fake provider plays Anthropic and answers
// with the rate-limit error, and the state file says the 5h window is full. Waits are
// a few seconds long. Run with:
// node --test pi/extensions/rate-limit-wait/lifecycle.test.ts

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import {
	type AgentSession,
	createAgentSession,
	DefaultResourceLoader,
	ModelRuntime,
	SessionManager,
	SettingsManager,
} from "@earendil-works/pi-coding-agent";

import { markSubagentSession, unmarkSubagentSession } from "../pi-inline-subagents/session-ids.ts";
import { createRateLimitWait, type RateLimitWaitOptions } from "./index.ts";
import { pendingResume } from "./resume-slot.ts";
import { writeState } from "./state.ts";

const RATE_LIMITED = () =>
	fauxAssistantMessage("", { stopReason: "error", errorMessage: '429 {"type":"rate_limit_error","message":"limit"}' });
const SUMMARY_MARK = "context summarization assistant";

interface Harness {
	session: AgentSession;
	/** Replies for the conversation, in order; pi's compaction summaries are answered apart. */
	replies: Array<() => ReturnType<typeof fauxAssistantMessage>>;
	conversationCalls: () => number;
	shutdown: () => Promise<void>;
	emitShutdown: () => Promise<unknown>;
	/** True while rate-limit-wait keeps the session's resume mark. */
	resumePending: () => boolean;
}

async function harness(opts: {
	resetInS: number;
	options?: Partial<RateLimitWaitOptions>;
	mode?: "tui" | "print";
	beforeBind?: (session: AgentSession) => void;
	/** Loaded after rate-limit-wait, so its handlers run after the extension's. */
	otherExtension?: (pi: any, stateFile: string) => void;
	/** Mark the session as an inline sub-agent's, as pi-inline-subagents does. */
	subagent?: boolean;
	/** pi's compaction summary request fails. */
	summaryFails?: boolean;
}): Promise<Harness> {
	const dir = mkdtempSync(join(tmpdir(), "rate-limit-wait-"));
	const stateFile = join(dir, "state.json");
	const nowS = Date.now() / 1000;
	writeState({ capturedAt: nowS, fiveReset: nowS + opts.resetInS, fiveUtil: 1, fiveStatus: "rejected" }, stateFile);
	const options: RateLimitWaitOptions = {
		stateFile,
		resetMarginS: 0,
		pollMs: 20,
		compactMinWaitS: 1,
		compactMinTokens: 10,
		...opts.options,
	};

	const replies: Harness["replies"] = [];
	let conversationCalls = 0;
	const faux = fauxProvider({ provider: "anthropic", models: [{ id: "faux-opus", contextWindow: 200_000 }] });
	const respond = (context: unknown) => {
		if (JSON.stringify(context).includes(SUMMARY_MARK)) {
			return opts.summaryFails
				? fauxAssistantMessage("", { stopReason: "error", errorMessage: "summary failed" })
				: fauxAssistantMessage("## Goal\nSummary of the work.");
		}
		conversationCalls++;
		const next = replies.shift();
		return next ? next() : fauxAssistantMessage("(no scripted reply)");
	};
	faux.setResponses(Array.from({ length: 50 }, () => respond));

	const modelRuntime = await ModelRuntime.create({ refreshOnCreate: false, authPath: join(dir, "auth.json"), modelsPath: null });
	modelRuntime.registerNativeProvider(faux.provider);
	const settingsManager = SettingsManager.inMemory({ retry: { enabled: false }, compaction: { keepRecentTokens: 1 } } as any);
	const resourceLoader = new DefaultResourceLoader({
		cwd: dir,
		agentDir: dir,
		settingsManager,
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
		noContextFiles: true,
		extensionFactories: [
			{ name: "rate-limit-wait", factory: createRateLimitWait(options) },
			...(opts.otherExtension ? [{ name: "other", factory: (pi: any) => opts.otherExtension!(pi, stateFile) }] : []),
		],
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd: dir,
		agentDir: dir,
		model: faux.getModel(),
		resourceLoader,
		sessionManager: SessionManager.inMemory(dir),
		settingsManager,
		modelRuntime,
	});
	const sessionId = session.sessionManager.getSessionId();
	if (opts.subagent) markSubagentSession(sessionId);
	opts.beforeBind?.(session);
	await session.bindExtensions({ mode: opts.mode ?? "tui" });
	let ended = false;
	const shutdown = async () => {
		if (ended) return;
		ended = true;
		await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" } as any);
		session.dispose();
		if (opts.subagent) unmarkSubagentSession(sessionId);
		rmSync(dir, { recursive: true, force: true });
	};
	// The event alone, as pi sends it before a session is replaced; the session stays usable.
	const emitShutdown = () => session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" } as any);
	const resumePending = () => pendingResume(sessionId) !== undefined;
	return { session, replies, conversationCalls: () => conversationCalls, shutdown, emitShutdown, resumePending };
}

/** Two good turns, so there is something to compact, then a turn that hits the limit. */
async function runIntoLimit(h: Harness, afterLimit: Harness["replies"] = []): Promise<void> {
	h.replies.push(
		() => fauxAssistantMessage("First answer with some words in it."),
		() => fauxAssistantMessage("Second answer with some more words."),
		RATE_LIMITED,
		...afterLimit,
	);
	await h.session.prompt("first task", { expandPromptTemplates: false });
	await h.session.prompt("second task", { expandPromptTemplates: false });
	await h.session.prompt("third task", { expandPromptTemplates: false });
}

function entryKinds(session: AgentSession): string[] {
	return session.sessionManager.getBranch().map((e: any) => {
		if (e.type === "message") return e.message.stopReason === "error" ? "error" : e.message.role;
		if (e.type === "custom_message") return `custom:${e.customType}`;
		return e.type;
	});
}

async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
	const end = Date.now() + timeoutMs;
	while (!check()) {
		if (Date.now() > end) throw new Error("timed out");
		await new Promise((r) => setTimeout(r, 20));
	}
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("a long wait with a large context compacts, then resumes at the reset", async () => {
	const h = await harness({ resetInS: 2 });
	await runIntoLimit(h);
	h.replies.push(() => fauxAssistantMessage("Resumed and done."));
	await h.session.waitForIdle();

	await until(() => h.session.getLastAssistantText() === "Resumed and done.");
	await h.session.waitForIdle();
	const kinds = entryKinds(h.session);
	const compaction = kinds.indexOf("compaction");
	const resume = kinds.indexOf("custom:rate-limit-wait");
	assert.ok(compaction > kinds.indexOf("error"), `compaction after the error: ${kinds}`);
	assert.ok(resume > compaction, `resume after the compaction: ${kinds}`);
	assert.equal(kinds.at(-1), "assistant");
	await h.shutdown();
});

test("a small context holds the run and continues it, with no compaction", async () => {
	const h = await harness({ resetInS: 2, options: { compactMinTokens: 1_000_000 } });
	const started = Date.now();
	await runIntoLimit(h, [() => fauxAssistantMessage("Resumed and done.")]);
	// The hold path keeps the run going, so prompt() returns only after the reset.
	assert.ok(Date.now() - started >= 1500, "prompt() returned before the reset");
	const kinds = entryKinds(h.session);
	assert.ok(!kinds.includes("compaction"), `no compaction: ${kinds}`);
	assert.ok(kinds.includes("custom:rate-limit-wait"));
	assert.equal(h.session.getLastAssistantText(), "Resumed and done.");
	await h.shutdown();
});

test("a print-mode session holds the run, because it would exit at the settle", async () => {
	const h = await harness({ resetInS: 2, mode: "print" });
	await runIntoLimit(h, [() => fauxAssistantMessage("Resumed and done.")]);
	assert.ok(!entryKinds(h.session).includes("compaction"));
	assert.equal(h.session.getLastAssistantText(), "Resumed and done.");
	await h.shutdown();
});

test("a run that another extension continued past the limit is not compacted or resumed", async () => {
	let continued = false;
	const h = await harness({
		resetInS: 2,
		subagent: true,
		otherExtension: (pi) => {
			pi.on("agent_before_settle", (event: any) => {
				if (event.outcome !== "error" || continued) return;
				continued = true;
				return {
					entries: [...event.entries, { type: "custom_message", customType: "other", display: false, content: "Try again." }],
					continue: true,
				};
			});
		},
	});
	await runIntoLimit(h, [() => fauxAssistantMessage("Done after the other extension's retry.")]);
	await h.session.waitForIdle();
	await sleep(2500);
	const kinds = entryKinds(h.session);
	assert.ok(continued);
	assert.equal(h.resumePending(), false);
	assert.ok(!kinds.includes("compaction"), `no compaction: ${kinds}`);
	assert.ok(!kinds.includes("custom:rate-limit-wait"), `no resume: ${kinds}`);
	await h.shutdown();
});

test("a continued run that hits the 7-day limit next does not compact or resume", async () => {
	let continued = false;
	const h = await harness({
		resetInS: 2,
		subagent: true,
		otherExtension: (pi, stateFile) => {
			pi.on("agent_before_settle", (event: any) => {
				if (event.outcome !== "error" || continued) return;
				continued = true;
				const nowS = Date.now() / 1000;
				writeState({ capturedAt: nowS, fiveReset: nowS + 2, fiveUtil: 1, sevenStatus: "rejected" }, stateFile);
				return {
					entries: [...event.entries, { type: "custom_message", customType: "other", display: false, content: "Try again." }],
					continue: true,
				};
			});
		},
	});
	await runIntoLimit(h, [RATE_LIMITED]);
	await h.session.waitForIdle();
	assert.ok(continued);
	assert.equal(h.resumePending(), false);
	const calls = h.conversationCalls();
	await sleep(2500);
	assert.equal(h.conversationCalls(), calls);
	assert.ok(!entryKinds(h.session).includes("compaction"), `no compaction: ${entryKinds(h.session)}`);
	await h.shutdown();
});

test("a prompt during the background wait ends it: no resume message follows", async () => {
	const h = await harness({ resetInS: 2, subagent: true });
	await runIntoLimit(h);
	await until(() => entryKinds(h.session).includes("compaction"));
	h.replies.push(() => fauxAssistantMessage("Answer to the new prompt."));
	await h.session.prompt("something new", { expandPromptTemplates: false });
	const calls = h.conversationCalls();
	await sleep(2500);
	assert.ok(!entryKinds(h.session).includes("custom:rate-limit-wait"), `no resume: ${entryKinds(h.session)}`);
	assert.equal(h.conversationCalls(), calls);
	assert.equal(h.resumePending(), false);
	await h.shutdown();
});

test("a session shutdown during the background wait ends it: no request follows", async () => {
	const h = await harness({ resetInS: 2, subagent: true });
	await runIntoLimit(h);
	await until(() => entryKinds(h.session).includes("compaction"));
	const calls = h.conversationCalls();
	await h.emitShutdown();
	assert.equal(h.resumePending(), false);
	await sleep(2500);
	assert.equal(h.conversationCalls(), calls);
	await h.shutdown();
});

test("/rate-wait now during the background wait resumes at once", async () => {
	const h = await harness({ resetInS: 600, subagent: true });
	await runIntoLimit(h);
	await until(() => entryKinds(h.session).includes("compaction"));
	h.replies.push(() => fauxAssistantMessage("Resumed early."));
	await h.session.prompt("/rate-wait now");
	await until(() => h.session.getLastAssistantText() === "Resumed early.");
	assert.equal(h.resumePending(), false);
	await h.shutdown();
});

test("/rate-wait cancel during the background wait: no resume", async () => {
	const h = await harness({ resetInS: 2, subagent: true });
	await runIntoLimit(h);
	await until(() => entryKinds(h.session).includes("compaction"));
	await h.session.prompt("/rate-wait cancel");
	await until(() => !h.resumePending());
	const calls = h.conversationCalls();
	await sleep(2500);
	assert.ok(!entryKinds(h.session).includes("custom:rate-limit-wait"));
	assert.equal(h.conversationCalls(), calls);
	await h.shutdown();
});

test("an inline sub-agent's session stays marked until the resume run is active", async () => {
	let sessionId = "";
	const h = await harness({
		resetInS: 2,
		mode: "print", // what an inline child reports
		subagent: true,
		beforeBind: (session) => (sessionId = session.sessionManager.getSessionId()),
	});
	try {
		await runIntoLimit(h);
		h.replies.push(() => fauxAssistantMessage("Resumed and done."));
		// What pi-inline-subagents sees when the run settles: idle, with a resume pending.
		await h.session.waitForIdle();
		const resume = pendingResume(sessionId);
		assert.ok(resume, "no resume pending after the settle");
		await resume;
		assert.ok(!h.session.isIdle, "the mark ended before the resume run was active");
		await h.session.waitForIdle();
		assert.equal(h.session.getLastAssistantText(), "Resumed and done.");
		assert.ok(entryKinds(h.session).includes("compaction"));
		assert.equal(pendingResume(sessionId), undefined);
	} finally {
		await h.shutdown();
	}
});

test("a shutdown during the compaction ends the wait and the mark", async () => {
	const h = await harness({ resetInS: 600, mode: "print", subagent: true });
	await runIntoLimit(h);
	assert.equal(h.resumePending(), true);
	await h.emitShutdown();
	assert.equal(h.resumePending(), false);
	await h.shutdown();
});

test("Escape at the limit ends the wait and the mark: no compaction, no resume", async () => {
	const h = await harness({
		resetInS: 2,
		subagent: true,
		otherExtension: (pi) => {
			pi.on("agent_before_settle", (event: any, ctx: any) => {
				if (event.outcome === "error") ctx.abort();
			});
		},
	});
	await runIntoLimit(h);
	await h.session.waitForIdle();
	assert.equal(h.resumePending(), false);
	const calls = h.conversationCalls();
	await sleep(2500);
	assert.equal(h.conversationCalls(), calls);
	assert.ok(!entryKinds(h.session).includes("compaction"));
	await h.shutdown();
});

test("a failed compaction still resumes at the reset", async () => {
	const h = await harness({ resetInS: 2, subagent: true, summaryFails: true });
	await runIntoLimit(h, [() => fauxAssistantMessage("Resumed without a compaction.")]);
	await until(() => h.session.getLastAssistantText() === "Resumed without a compaction.");
	await h.session.waitForIdle();
	assert.ok(!entryKinds(h.session).includes("compaction"));
	assert.equal(h.resumePending(), false);
	await h.shutdown();
});
