/**
 * rate-limit-wait: wait out the Anthropic 5-hour limit, then continue the run.
 *
 * Every successful Anthropic response carries `anthropic-ratelimit-unified-*` headers.
 * The extension writes them to a state file that all pi processes share, so a delegate
 * that fails on its first request still knows the reset time.
 *
 * When a run settles with the Anthropic `rate_limit_error` (after pi's own short
 * retries), the extension waits until the 5-hour window resets, on one of two paths:
 *
 * - Hold: wait in `agent_before_settle`, then add one message and continue the run.
 * - Compact and resume: for a long wait and a large context. The prompt cache cannot
 *   live through the wait, so the first request after the reset writes the whole
 *   context to it again. Compacting first makes that write small. The run settles,
 *   `ctx.compact()` runs (pi-blackhole does the work when installed), and at the reset
 *   a new run starts with the same message. An inline sub-agent stays running through
 *   this wait (resume-slot.ts).
 *
 * A 7-day limit is not waited for. `/rate-wait` shows the state, `/rate-wait now` ends
 * the wait and retries at once, `/rate-wait cancel` ends the wait and lets the run stop.
 */
import { isSubagentSession } from "../pi-inline-subagents/session-ids.ts";
import { markResumePending } from "./resume-slot.ts";
import { type LimitState, pct, readState, STATE_FILE, stateFromHeaders, windowEnded, writeState } from "./state.ts";

const STATUS_KEY = "rate-limit-wait";
const RATE_LIMIT_ERROR = /rate_limit_error|exceed your account's rate limit/i;
const NEAR_FULL = 0.9;
const UNKNOWN_RETRY_S = 300;
const PASSED_RETRY_S = 60;
const MAX_WAIT_S = 5 * 3600 + 15 * 60;
const MAX_WAITS_PER_RUN = 8;
const RESUME_TEXT =
	"The Anthropic rate limit stopped the previous request. The limit window has now reset. Continue the task from where you stopped.";

export interface RateLimitWaitOptions {
	stateFile: string;
	/** Seconds past the 5h reset time before the retry. */
	resetMarginS: number;
	/** How often a wait checks the clock and `/rate-wait now|cancel`. */
	pollMs: number;
	/** A shorter wait holds the run: the prompt cache (at most 1 h) may outlive it. */
	compactMinWaitS: number;
	/** A smaller context holds the run: the compaction would save too little. */
	compactMinTokens: number;
}

export const DEFAULT_OPTIONS: RateLimitWaitOptions = {
	stateFile: STATE_FILE,
	resetMarginS: 60,
	pollMs: 1000,
	compactMinWaitS: 3600,
	compactMinTokens: 80_000,
};

type Decision =
	| { action: "wait"; untilS: number; reason: string }
	| { action: "stop"; reason: string };

export function decide(state: LimitState | undefined, nowS: number, resetMarginS = DEFAULT_OPTIONS.resetMarginS): Decision {
	if (state?.sevenStatus === "rejected" || (state?.sevenUtil ?? 0) >= 1) {
		const when = state?.sevenReset ? new Date(state.sevenReset * 1000).toLocaleString() : "unknown";
		return { action: "stop", reason: `7-day limit reached (resets ${when}); not waiting` };
	}
	if (!state?.fiveReset) {
		return { action: "wait", untilS: nowS + UNKNOWN_RETRY_S, reason: "5h reset time unknown; retry in 5 min" };
	}
	if (windowEnded(state.fiveReset, nowS)) {
		return { action: "wait", untilS: nowS + PASSED_RETRY_S, reason: "5h reset time has passed; retry in 1 min" };
	}
	const nearFull = state.fiveStatus === "rejected" || (state.fiveUtil ?? 0) >= NEAR_FULL;
	if (!nearFull) {
		return {
			action: "stop",
			reason: `5h window only ${Math.round((state.fiveUtil ?? 0) * 100)}% used; this is not the 5h limit`,
		};
	}
	const untilS = Math.min(state.fiveReset + resetMarginS, nowS + MAX_WAIT_S);
	return { action: "wait", untilS, reason: "5h limit reached" };
}

export interface WaitPathInput {
	waitS: number;
	/** `ctx.getContextUsage()?.tokens`: null right after a compaction, undefined when unknown. */
	contextTokens: number | null | undefined;
	/** `ctx.mode`. */
	mode: string;
	isInlineSubagent: boolean;
	/** A pi-herdr-delegate child: it reports its result when the run settles. */
	isDelegateJob: boolean;
}

/**
 * "compact" only for a long wait, a large context, and a session that outlives the
 * settle. A print or json run exits when it settles; an inline sub-agent reports
 * mode "print" but lives in the parent's process.
 */
export function chooseWaitPath(input: WaitPathInput, options: Pick<RateLimitWaitOptions, "compactMinWaitS" | "compactMinTokens">): "hold" | "compact" {
	if (input.waitS <= options.compactMinWaitS) return "hold";
	if (input.contextTokens == null || input.contextTokens <= options.compactMinTokens) return "hold";
	const outlivesSettle = input.isInlineSubagent || (input.mode === "tui" && !input.isDelegateJob);
	return outlivesSettle ? "compact" : "hold";
}

function isRateLimitError(message: any): boolean {
	return (
		message?.role === "assistant" &&
		message.stopReason === "error" &&
		message.provider === "anthropic" &&
		RATE_LIMIT_ERROR.test(message.errorMessage ?? "")
	);
}

function lastAssistant(messages: any[]): any | undefined {
	for (let i = messages.length - 1; i >= 0; i--) {
		if (messages[i]?.role === "assistant") return messages[i];
	}
	return undefined;
}

function lastAssistantOnBranch(ctx: any): any | undefined {
	const entries: any[] = ctx.sessionManager.getBranch();
	return lastAssistant(entries.filter((e) => e.type === "message").map((e) => e.message));
}

function formatLeft(seconds: number): string {
	const s = Math.max(0, Math.round(seconds));
	const h = Math.floor(s / 3600);
	const m = Math.floor((s % 3600) / 60);
	const r = s % 60;
	return h > 0 ? `${h}h${String(m).padStart(2, "0")}m` : `${m}m${String(r).padStart(2, "0")}s`;
}

type CountdownEnd = "elapsed" | "now" | "cancel" | "aborted";

/** A compact-and-resume wait, from the settle at the limit to the resume. */
interface BackgroundWait {
	untilS: number;
	/** Aborted when a newer run or a session shutdown makes the resume wrong. */
	controller: AbortController;
	/** Ends the resume mark that keeps an inline sub-agent running. */
	release: () => void;
	/** Set at the settle of the run that hit the limit; later settles leave the wait alone. */
	settled: boolean;
}

export function createRateLimitWait(options: RateLimitWaitOptions) {
	return function (pi: any) {
		let waitsThisRun = 0;
		let command: "now" | "cancel" | undefined;
		let holding = false;
		let background: BackgroundWait | undefined;
		let disposed = false;

		const isWaiting = () => holding || background !== undefined;

		async function countdown(untilS: number, signal: AbortSignal | undefined, ctx: any): Promise<CountdownEnd> {
			try {
				while (Date.now() / 1000 < untilS && !command && !signal?.aborted) {
					ctx.ui?.setStatus?.(STATUS_KEY, `⏳ rate limit: ${formatLeft(untilS - Date.now() / 1000)} left`);
					await new Promise((resolve) => setTimeout(resolve, options.pollMs));
				}
			} finally {
				try {
					ctx.ui?.setStatus?.(STATUS_KEY, undefined);
				} catch {
					// A session that ended has no status line to clear.
				}
			}
			if (signal?.aborted) return "aborted";
			return command ?? "elapsed";
		}

		function endBackgroundWait(wait: BackgroundWait): void {
			if (background === wait) background = undefined;
			wait.release();
		}

		function startCountdown(wait: BackgroundWait, ctx: any): void {
			if (disposed || wait.controller.signal.aborted) {
				endBackgroundWait(wait);
				return;
			}
			void (async () => {
				try {
					const end = await countdown(wait.untilS, wait.controller.signal, ctx);
					if (end === "cancel") ctx.ui?.notify?.("rate-limit-wait: wait cancelled", "info");
					if ((end === "elapsed" || end === "now") && !disposed && ctx.isIdle()) {
						pi.sendMessage({ customType: STATUS_KEY, display: true, content: RESUME_TEXT }, { triggerTurn: true });
					}
				} catch {
					// The session ended during the wait: its ctx and pi throw, and no resume is due.
				} finally {
					// sendMessage on an idle session marks the run active before it returns, so a
					// sub-agent that sees the mark go sees a busy session, not a finished one.
					endBackgroundWait(wait);
				}
			})();
		}

		pi.on("after_provider_response", (event: { status: number; headers: Record<string, string> }) => {
			const state = stateFromHeaders(event.headers ?? {}, Date.now() / 1000);
			if (state) writeState(state, options.stateFile);
		});

		pi.on("before_agent_start", (event: any) => {
			const ownResume = event.messageType === "custom" && event.message?.customType === STATUS_KEY;
			if (!ownResume) background?.controller.abort();
		});

		pi.on("agent_settled", (event: any, ctx: any) => {
			waitsThisRun = 0;
			const wait = background;
			if (!wait || wait.settled) return;
			wait.settled = true;
			const giveUp = () => {
				wait.controller.abort();
				endBackgroundWait(wait);
			};
			try {
				if (command === "cancel") {
					ctx.ui?.notify?.("rate-limit-wait: wait cancelled", "info");
					giveUp();
					return;
				}
				// Escape, or another extension continued the run past the limit and it succeeded.
				if (event.aborted || !isRateLimitError(lastAssistantOnBranch(ctx))) {
					giveUp();
					return;
				}
				const until = new Date(wait.untilS * 1000).toLocaleTimeString();
				// Compaction needs an idle session: it aborts the active run first. This is the
				// first point where the run that hit the limit is no longer active.
				ctx.compact({
					onComplete: () => startCountdown(wait, ctx),
					onError: (error: Error) => {
						// "Compaction cancelled" comes from Escape during the compaction and from
						// pi-blackhole declining a cut; both still resume. A session that is closing
						// aborts the wait through session_shutdown.
						if (!disposed) {
							const why = error.message === "Compaction cancelled" ? "compaction skipped" : `compaction failed (${error.message})`;
							ctx.ui?.notify?.(`rate-limit-wait: ${why}; resuming at ${until} (/rate-wait cancel to stop)`, "warning");
						}
						startCountdown(wait, ctx);
					},
				});
			} catch {
				// A wait left marked would keep an inline sub-agent waiting until it is stopped.
				giveUp();
			}
		});

		pi.on("session_shutdown", () => {
			disposed = true;
			if (background) {
				background.controller.abort();
				endBackgroundWait(background);
			}
		});

		pi.on("agent_before_settle", async (event: any, ctx: any) => {
			// pi continued a run that already chose the compact path (a queued message, or
			// another extension's continue): only a new limit hit in this pass may wait.
			if (background && !background.settled) {
				background.controller.abort();
				endBackgroundWait(background);
			}
			if (event.outcome !== "error") return;
			if (!isRateLimitError(lastAssistant(event.context?.contextMessages ?? []))) return;

			const nowS = Date.now() / 1000;
			const decision = decide(readState(options.stateFile), nowS, options.resetMarginS);
			if (decision.action === "stop") {
				ctx.ui?.notify?.(`rate-limit-wait: ${decision.reason}`, "warning");
				return;
			}
			if (waitsThisRun >= MAX_WAITS_PER_RUN) {
				ctx.ui?.notify?.(`rate-limit-wait: gave up after ${MAX_WAITS_PER_RUN} waits`, "error");
				return;
			}
			waitsThisRun++;
			command = undefined;
			const until = new Date(decision.untilS * 1000).toLocaleTimeString();
			const sessionId: string = ctx.sessionManager.getSessionId();

			const path = chooseWaitPath(
				{
					waitS: decision.untilS - nowS,
					contextTokens: ctx.getContextUsage?.()?.tokens,
					mode: ctx.mode,
					isInlineSubagent: isSubagentSession(sessionId),
					isDelegateJob: process.env.PI_DELEGATE_JOB !== undefined,
				},
				options,
			);
			if (path === "compact") {
				// The mark goes before the run settles: a sub-agent checks it as soon as its session is idle.
				background = { untilS: decision.untilS, controller: new AbortController(), release: markResumePending(sessionId), settled: false };
				ctx.ui?.notify?.(
					`rate-limit-wait: ${decision.reason}. Compacting, then resuming at ${until} (/rate-wait now | cancel).`,
					"warning",
				);
				return;
			}

			ctx.ui?.notify?.(`rate-limit-wait: ${decision.reason}. Waiting until ${until} (/rate-wait now | cancel).`, "warning");
			holding = true;
			let end: CountdownEnd;
			try {
				end = await countdown(decision.untilS, ctx.signal, ctx);
			} finally {
				holding = false;
			}
			if (end === "cancel" || end === "aborted") {
				ctx.ui?.notify?.("rate-limit-wait: wait cancelled", "info");
				return;
			}
			return {
				continue: true,
				entries: [{ type: "custom_message", customType: STATUS_KEY, display: true, content: RESUME_TEXT }],
			};
		});

		pi.registerCommand("rate-wait", {
			description: "Show the Anthropic rate-limit state, or end a wait: /rate-wait [now|cancel]",
			handler: async (args: string, ctx: any) => {
				const arg = (args ?? "").trim();
				if (arg === "now" || arg === "cancel") {
					if (!isWaiting()) {
						ctx.ui.notify("rate-limit-wait: no wait is running", "info");
						return;
					}
					command = arg;
					return;
				}
				const s = readState(options.stateFile);
				if (!s) {
					ctx.ui.notify("rate-limit-wait: no Anthropic rate-limit headers recorded yet", "info");
					return;
				}
				const fmt = (t?: number) => (t ? new Date(t * 1000).toLocaleString() : "?");
				ctx.ui.notify(
					`5h: ${pct(s.fiveUtil)} (${s.fiveStatus}), resets ${fmt(s.fiveReset)}\n` +
						`7d: ${pct(s.sevenUtil)} (${s.sevenStatus}), resets ${fmt(s.sevenReset)}\n` +
						`captured ${fmt(s.capturedAt)}${isWaiting() ? "\nwait running" : ""}`,
					"info",
				);
			},
		});
	};
}

export default createRateLimitWait(DEFAULT_OPTIONS);
