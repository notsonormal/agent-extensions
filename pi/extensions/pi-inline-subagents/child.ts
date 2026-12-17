// One sub-agent: an in-process pi session that runs one task, and can be continued
// with a new message after it finished.
//
// The child is a normal AgentSession. It writes a normal session file next to the
// parent's (<parent>.jsonl → <parent>/<time>_<id>.jsonl), and its header names the
// parent. Live state comes from the session object itself, so the viewer needs no
// file tailing while the child runs.
//
// A child that gets the subagent tool (below the last level, depth < MAX_DEPTH, and
// allowed by its role and its parent's tools) gets the sub-agent tools as
// customTools, so it is a Caller for its own kids: it gives them its tools and
// thinking level, takes their background answers into its own conversation
// (answers.ts), and gives up its place in the run limit while it waits for them
// (place-holder.ts), so the tree cannot deadlock on the limit.

import {
  type AgentSession,
  type AgentSessionEvent,
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
  type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";
import { existsSync } from "node:fs";
import * as path from "node:path";

import { BackgroundAnswers, takeAnswerMessage } from "./answers.ts";
import { childRequestOptions } from "./cache.ts";
import { errorText, formatElapsed, formatTokens, modelId, type Source, type Steer } from "./format.ts";
import { PlaceHolder } from "./place-holder.ts";
import { pendingResume } from "../rate-limit-wait/resume-slot.ts";
import { markSubagentSession, unmarkSubagentSession } from "./session-ids.ts";
import { pinTask } from "./pin-task.ts";
import type { RunLimit } from "./run-limit.ts";
import type { Caller } from "./tools.ts";
import { type ChildTools, type RegisteredTool, subagentPrompt, subtreeDeepestFirst } from "./tree.ts";

export type ChildStatus = "queued" | "starting" | "running" | "done" | "failed" | "aborted";

export interface ChildOptions {
  id: string;
  /** The child that started this one; undefined when the main session did. */
  parent?: Child;
  /** 1 for a child of the main session. */
  depth: number;
  role: string;
  description: string;
  task: string;
  background: boolean;
  cwd: string;
  agentDir: string;
  parentSessionFile?: string;
  model?: Model<any>;
  thinkingLevel?: string;
  /** The tools it may register and those active at its start (toolsForChild). */
  tools: Pick<ChildTools, "allowed" | "active">;
  rolePrompt?: string;
  /** Extension files the child must not load (this extension, terminal trackers). */
  skipExtensions: (resolvedPath: string) => boolean;
  /** The run limit the child takes its places from. */
  runLimit: RunLimit;
  /** The sub-agent tools for this child's own kids; undefined when it does not get the subagent tool. */
  subagentTools?: (caller: Caller) => ToolDefinition[];
}

export function childSessionDir(parentSessionFile: string): string {
  return path.join(path.dirname(parentSessionFile), path.basename(parentSessionFile).replace(/\.jsonl$/i, ""));
}

export class Child implements Caller {
  readonly id: string;
  readonly parent?: Child;
  readonly depth: number;
  readonly kids: Child[] = [];
  readonly role: string;
  readonly description: string;
  readonly task: string;
  /** How the current or last run reports: a background run answers by message. */
  background: boolean;
  /** When the current run got its place; the run time counts from here, not from the call. */
  private started = Date.now();
  /** Run time of the runs before this one, so a continued child shows the total. */
  private ranMs = 0;
  status: ChildStatus = "starting";
  endedAt?: number;
  session?: AgentSession;
  sessionFile?: string;
  modelLabel?: string;
  /** Why the run failed or stopped; set when run() throws. */
  error?: string;
  /** Who stopped the current run, when it was stopped. */
  stoppedBy?: Source;
  /** Last tool name or "thinking", for the one-line widget. */
  activity = "starting";
  readonly thinkingLevel?: string;
  /** Tool calls started so far. */
  toolCalls = 0;
  /** Context size after the last model reply (kept after dispose). */
  contextTokens?: number;
  contextPercent?: number;
  contextWindow?: number;
  /** Token and cost totals over all model replies, as pi's footer shows them. */
  readonly usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };
  /** Hidden from the widget by the user (x on a finished row). */
  dismissed = false;

  /** Messages sent to the child while the current run went on; reported with its answer. */
  private steers: Steer[] = [];
  /** Snapshot taken when the child ends, because dispose() releases the session. */
  private finalMessages?: any[];
  private listeners = new Set<(event?: AgentSessionEvent) => void>();
  private unsubscribe?: () => void;
  private abortRequested = false;
  /** Resolves when the current run is stopped, so a wait that nothing else ends can give up. */
  private stopped = deferred();
  /** Its place in the run limit of its provider, given up while it waits on its kids. */
  private readonly places: PlaceHolder;
  /** Answers of its background kids for the current run. */
  readonly answers = new BackgroundAnswers();

  private readonly options: ChildOptions;

  constructor(options: ChildOptions) {
    this.options = options;
    this.id = options.id;
    this.parent = options.parent;
    this.depth = options.depth;
    this.role = options.role;
    this.description = options.description;
    this.task = options.task;
    this.background = options.background;
    this.thinkingLevel = options.thinkingLevel;
    this.places = new PlaceHolder(options.runLimit, options.role, options.model && modelId(options.model), (queued) =>
      this.onPlace(queued),
    );
    options.parent?.kids.push(this);
  }

  /** "12s" or "3m05s" over all runs, frozen at the end of each. */
  get elapsed(): string {
    return formatElapsed(this.ranMs + (this.endedAt === undefined ? Date.now() - this.started : 0));
  }

  /** "8.1k ctx", or "" before the first model reply. */
  get contextLabel(): string {
    return this.contextTokens === undefined ? "" : `${formatTokens(this.contextTokens)} ctx`;
  }

  get messages(): any[] {
    return this.finalMessages ?? [...(this.session?.messages ?? [])];
  }

  /** True from the call until the end, while it waits for a place too. */
  get running(): boolean {
    return this.status === "queued" || this.status === "starting" || this.status === "running";
  }

  /** Listeners get every session event, plus a bare call on status changes. */
  on(listener: (event?: AgentSessionEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emit(event?: AgentSessionEvent): void {
    for (const listener of [...this.listeners]) {
      try {
        listener(event);
      } catch {
        // A broken listener must not stop the child.
      }
    }
  }

  // ── Caller, for this child's own kids ─────────────────────────────────────

  /** The Caller's own node in the tree. A getter, because the Caller of the main session has none. */
  get self(): Child {
    return this;
  }

  /** A stop through this child's aborted tool call counts as its parent's (the user's x is marked first). */
  readonly stopsAs: Source = "parent";

  activeTools(): string[] {
    return this.session?.getActiveToolNames() ?? [];
  }

  registeredTools(): RegisteredTool[] {
    return this.session?.getAllTools().map((tool) => ({ name: tool.name, extensionPath: tool.sourceInfo.path })) ?? [];
  }

  thinking(): string | undefined {
    return this.session?.thinkingLevel ?? this.thinkingLevel;
  }

  /** The answer goes into this child's conversation at its next pause between tool calls, or as a new turn (see turns()). */
  awaitBackground(kid: Child, answer: Promise<string | undefined>): void {
    this.answers.expect(kid.id, answer);
  }

  /** Runs `wait` without a place in the run limit: a child that waits on its kids sends no requests. */
  whileWaiting<T>(wait: () => Promise<T>, label: string): Promise<T> {
    this.activity = `waiting for ${label}`;
    this.emit();
    return this.places.whileWaiting(wait);
  }

  /** Its place in the queue changed, or (undefined) a place claimed back after a wait is ready. */
  private onPlace(queued: number | undefined): void {
    if (queued !== undefined) this.activity = queuedActivity(queued);
    else if (this.status === "running") this.activity = "running";
    this.emit();
  }

  // ── runs ──────────────────────────────────────────────────────────────────

  /**
   * Gets the child ready for a run: clears the state of a past run and takes a place
   * in the run limit. Resolves with its place in the queue, or undefined when it may
   * start. With no model, pi picks its default inside the child, so the provider is
   * unknown and the child takes no place. When no place can be claimed, a new child
   * fails, and a finished one keeps the state of its last run.
   */
  async prepareRun(background: boolean): Promise<number | undefined> {
    if (this.running && this.session) throw new Error(`${this.id} is running`);
    const before = this.runState();
    this.background = background;
    this.status = "starting";
    this.activity = "starting";
    this.endedAt = undefined;
    this.error = undefined;
    this.stoppedBy = undefined;
    this.abortRequested = false;
    this.stopped = deferred();
    this.dismissed = false;
    this.steers = [];
    this.started = Date.now();
    // The ended session of a past run; finalMessages keep its conversation on screen.
    this.session = undefined;
    this.answers.reset();
    this.emit();
    let queued: number | undefined;
    try {
      queued = await this.places.begin();
    } catch (err) {
      if (before.endedAt === undefined) {
        this.error = errorText(err);
        this.finish("failed");
      } else {
        Object.assign(this, before);
        this.emit();
      }
      throw err;
    }
    if (queued !== undefined && !this.abortRequested) {
      this.status = "queued";
      this.emit();
    }
    return queued;
  }

  /** The fields prepareRun resets, so a continue that gets no place can put them back. */
  private runState() {
    const { background, status, activity, endedAt, error, stoppedBy, dismissed, started, session } = this;
    return { background, status, activity, endedAt, error, stoppedBy, dismissed, started, session };
  }

  /** Runs the task to the end. Resolves with the final answer, or throws. Call prepareRun() first. */
  run(): Promise<string> {
    return this.runWith(this.task, () => {
      const o = this.options;
      return o.parentSessionFile
        ? SessionManager.create(o.cwd, childSessionDir(o.parentSessionFile), { parentSession: o.parentSessionFile })
        : SessionManager.inMemory(o.cwd);
    });
  }

  /**
   * Opens the session file of the finished child for a continue. Throws why it
   * cannot be continued, before anything of the child changed.
   */
  reopen(): SessionManager {
    if (this.running) throw new Error(`${this.id} is still running`);
    const file = this.sessionFile;
    if (!file) throw new Error(`${this.id} has no session file (the parent session has none), so it cannot be continued`);
    // open() starts a new session for a missing file, so check first.
    if (!existsSync(file)) throw new Error(`the session file of ${this.id} is missing: ${file}`);
    try {
      return SessionManager.open(file, path.dirname(file));
    } catch (err) {
      throw new Error(`the session file of ${this.id} cannot be read: ${errorText(err)}`);
    }
  }

  /** Continues the finished child in the session reopen() gave, with a new message. Call prepareRun() first. */
  continue(message: string, sessionManager: SessionManager): Promise<string> {
    return this.runWith(message, () => sessionManager);
  }

  private async runWith(prompt: string, sessionManager: () => SessionManager): Promise<string> {
    try {
      // A child stopped while it claimed its place holds none, so it must not wait for one.
      if (this.abortRequested) throw new Error("aborted before start");
      if (this.status === "queued") {
        await this.places.ready();
        this.status = "starting";
        this.activity = "starting";
        this.started = Date.now();
        this.emit();
      }
      if (this.abortRequested) throw new Error("aborted before start");
      const session = await this.create(sessionManager());
      this.session = session;
      this.finalMessages = undefined;
      if (this.abortRequested) throw new Error("aborted before start");
      this.unsubscribe = session.subscribe((event) => this.onEvent(session, event));
      this.status = "running";
      this.emit();

      await this.turns(session, prompt);

      if (this.abortRequested) throw new Error("aborted");
      const text = session.getLastAssistantText()?.trim();
      const last = [...session.messages].reverse().find((m: any) => m.role === "assistant") as any;
      if (last?.stopReason === "error") throw new Error(last.errorMessage || "the model call failed");
      this.finish("done");
      return text || "(the sub-agent finished without a text answer)";
    } catch (err) {
      this.error = errorText(err);
      // A child that fails takes its kids with it; their answers have nowhere to go.
      for (const kid of this.kids) if (kid.running) void stopSubtree(kid, "parent");
      this.finish(this.abortRequested ? "aborted" : "failed");
      throw err;
    }
  }

  /**
   * The prompt, then one more turn for each batch of background answers that came
   * while the child was idle (answers that come during a turn enter at its end, by
   * the turn_end handler in create()). The child does not finish while answers of
   * its background kids are still to come: it waits for them without a place in
   * the run limit.
   */
  private async turns(session: AgentSession, prompt: string): Promise<void> {
    await session.prompt(prompt, { expandPromptTemplates: false });
    await this.untilDone(session);
    for (;;) {
      if (this.abortRequested) return;
      const message = takeAnswerMessage(this.answers, true);
      if (message) {
        await session.sendCustomMessage(message, { triggerTurn: true });
        await this.untilDone(session);
        continue;
      }
      if (!this.answers.pending) return;
      const waiting = this.kids.filter((k) => k.running && k.background).map((k) => k.id);
      await this.whileWaiting(() => this.answers.next(), waiting.join(", ") || "background answers");
    }
  }

  private onEvent(session: AgentSession, event: AgentSessionEvent): void {
    if (event.type === "tool_execution_start") {
      this.activity = event.toolName;
      this.toolCalls++;
    } else if (event.type === "message_start" && event.message.role === "assistant") {
      this.activity = "thinking";
    } else if (event.type === "message_end" && event.message.role === "assistant") {
      const u = (event.message as any).usage;
      if (u) {
        this.usage.input += u.input ?? 0;
        this.usage.output += u.output ?? 0;
        this.usage.cacheRead += u.cacheRead ?? 0;
        this.usage.cacheWrite += u.cacheWrite ?? 0;
        this.usage.cost += u.cost?.total ?? 0;
      }
      const usage = session.getContextUsage();
      if (usage) this.contextWindow = usage.contextWindow;
      if (usage?.tokens != null) {
        this.contextTokens = usage.tokens;
        this.contextPercent = usage.percent ?? undefined;
      }
    }
    this.emit(event);
  }

  private async create(sessionManager: SessionManager): Promise<AgentSession> {
    const o = this.options;
    const settingsManager = SettingsManager.create(o.cwd, o.agentDir);
    const resourceLoader = new DefaultResourceLoader({
      cwd: o.cwd,
      agentDir: o.agentDir,
      settingsManager,
      // After a compaction the child's whole task goes back in front of the model (pin-task.ts).
      extensionFactories: [
        {
          name: "pin-task",
          hidden: true,
          factory: (pi) => {
            pi.on("context", (event) => {
              const messages = pinTask(event.messages, this.task);
              return messages ? { messages } : undefined;
            });
          },
        },
        // Background answers enter at the next pause between tool calls, not when the turn ends.
        {
          name: "background-answers",
          hidden: true,
          factory: (pi) => {
            pi.on("turn_end", (event) => {
              if (event.outcome !== "completed" || this.abortRequested) return undefined;
              const message = takeAnswerMessage(this.answers, true);
              if (!message) return undefined;
              return { entries: [...event.entries, { type: "custom_message", ...message }], continue: true };
            });
          },
        },
      ],
      appendSystemPrompt: [subagentPrompt(this.depth, o.subagentTools !== undefined), ...(o.rolePrompt ? [o.rolePrompt] : [])],
      extensionsOverride: (base) => ({
        ...base,
        extensions: base.extensions.filter((ext) => !o.skipExtensions(ext.resolvedPath || ext.path)),
      }),
    });
    await resourceLoader.reload();
    // Extensions such as pi-session-search see from this that the session is a sub-agent's
    // (session-ids.ts). Marked before they start, in createAgentSession / bindExtensions.
    markSubagentSession(sessionManager.getSessionId());

    const { session } = await createAgentSession({
      cwd: o.cwd,
      agentDir: o.agentDir,
      model: o.model,
      thinkingLevel: o.thinkingLevel as any,
      // The allowlist: the tools the child may register, the sub-agent tools included when it gets them (toolsForChild).
      tools: o.tools.allowed,
      customTools: o.subagentTools?.(this),
      resourceLoader,
      sessionManager,
      settingsManager,
    });
    // pi activates every allowed tool. The start set is narrower for a child without a
    // role list, so set it before the extensions start: their session_start handlers
    // (pi-web-access's, for one) then decide from it, as in the parent. A later tool
    // refresh activates every allowed tool again (see the README, Tools).
    session.setActiveToolsByName(o.tools.active);
    await session.bindExtensions({});
    // Every request of the child, summaries included, goes through its own
    // runtime (createAgentSession made one, so the parent's is not touched).
    // Patching here keeps pi's own stream function and its auth mark.
    const runtime = session.modelRuntime;
    const stream = runtime.streamSimple.bind(runtime);
    runtime.streamSimple = (model, context, options) => stream(model, context, childRequestOptions(options));
    // A name, so session lists and pi --resume show what the child was for. A continued session has it already.
    if (!this.sessionFile) session.setSessionName(`subagent · ${this.role} · ${this.description}`);
    this.sessionFile = sessionManager.getSessionFile();
    const model = session.model;
    this.modelLabel = model ? modelId(model) : undefined;
    return session;
  }

  private finish(status: ChildStatus): void {
    this.status = status;
    this.endedAt = Date.now();
    this.ranMs += this.endedAt - this.started;
    this.activity = status;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (this.session) this.finalMessages = [...this.session.messages];
    this.places.end();
    this.answers.reset();
    this.emit();
    // Not awaited: a slow or hung shutdown handler of an extension must not hold
    // back the answer. endSession never throws.
    const ended = this.session;
    if (ended) {
      const id = ended.sessionManager.getSessionId();
      void endSession(ended).then(() => unmarkSubagentSession(id));
    }
  }

  /** Frees the messages of a child the lists dropped. Its record and session file stay, so it can be continued. */
  forget(): void {
    if (this.running) return;
    this.finalMessages = undefined;
    this.session = undefined;
  }

  /** The messages sent to the child during the run that just ended, for its answer. */
  takeSteers(): Steer[] {
    return this.steers.splice(0);
  }

  /** Steering enters after the child's current turn. */
  async steer(text: string, from: Source): Promise<boolean> {
    if (!this.session || !this.running) return false;
    await this.session.steer(text);
    this.steers.push({ from, text });
    return true;
  }

  /**
   * Waits until the session is idle with no rate-limit resume pending. A run that
   * settled at the rate limit for a compact-and-resume wait (rate-limit-wait) is not
   * finished: it continues at the reset, maybe hours later. The child keeps its place
   * in the run limit: a child that took it would hit the same limit, and the resume
   * run starts before this wait ends.
   */
  private async untilDone(session: AgentSession): Promise<void> {
    await session.waitForIdle();
    for (;;) {
      if (this.abortRequested) return;
      const resume = pendingResume(session.sessionManager.getSessionId());
      if (!resume) return;
      this.activity = "waiting for rate limit reset";
      this.emit();
      await Promise.race([resume, this.stopped.promise]);
      if (this.status === "running") this.activity = "running";
      await session.waitForIdle();
    }
  }

  /** Marks the child stopped at once, so its run loop and its parent's see it before the session aborts. */
  markStopped(by: Source): void {
    this.abortRequested = true;
    this.stopped.resolve();
    this.stoppedBy ??= by;
    // A queued place is given up at once, and the run loop stops waiting for answers.
    this.places.stop();
    this.answers.reset();
  }

  async abort(by: Source): Promise<void> {
    this.markStopped(by);
    if (this.session && this.running) await this.session.abort();
  }
}

/**
 * Stops the child and every running sub-agent under it, the deepest first. All are
 * marked first, so a parent does not start a new turn when its kid's call fails.
 * Resolves with the number stopped.
 */
export async function stopSubtree(child: Child, by: Source): Promise<number> {
  const running = subtreeDeepestFirst(child).filter((c) => c.running);
  for (const c of running) c.markStopped(by);
  for (const c of running) await c.abort(by);
  return running.length;
}

/**
 * Ends a child session the way pi ends its own: session_shutdown first, then dispose.
 * dispose() alone marks the extensions' ctx stale without telling them, so an extension
 * with a timer or a pending promise would call a stale ctx, and that throw can crash pi.
 * The session object stays readable for the viewer. Never throws.
 *
 * This mirrors pi's emitSessionShutdownEvent, which the package does not export.
 * The reason is "quit": the event has no reason for "a sub-agent ended", and for the
 * child's extensions its session ends for good, as on quit.
 */
async function endSession(session: AgentSession): Promise<void> {
  try {
    const runner = session.extensionRunner;
    // emit() catches and reports the errors of each handler.
    if (runner.hasHandlers("session_shutdown")) await runner.emit({ type: "session_shutdown", reason: "quit" });
  } catch {
    // Dispose anyway.
  }
  try {
    session.dispose();
  } catch {
    // Already disposed.
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function queuedActivity(place: number): string {
  return `queued · place ${place}`;
}
