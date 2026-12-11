// One sub-agent: an in-process pi session that runs one task.
//
// The child is a normal AgentSession. It writes a normal session file next to the
// parent's (<parent>.jsonl → <parent>/<time>_<id>.jsonl), and its header names the
// parent. Live state comes from the session object itself, so the viewer needs no
// file tailing while the child runs.

import {
  type AgentSession,
  type AgentSessionEvent,
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type { Model } from "@earendil-works/pi-ai";
import * as path from "node:path";

import { childRequestOptions } from "./cache.ts";
import { errorText, formatElapsed, formatTokens } from "./format.ts";
import type { Place } from "./run-limit.ts";

export type ChildStatus = "queued" | "starting" | "running" | "done" | "failed" | "aborted";

export interface ChildOptions {
  id: string;
  role: string;
  description: string;
  task: string;
  background: boolean;
  cwd: string;
  agentDir: string;
  parentSessionFile?: string;
  model?: Model<any>;
  thinkingLevel?: string;
  tools?: string[];
  rolePrompt?: string;
  /** Extension files the child must not load (this extension, terminal trackers, pi-session-search). */
  skipExtensions: (resolvedPath: string) => boolean;
  /** Its place in the run limit of its provider. The child starts when the place is ready, and gives it up when it ends. */
  place?: Place;
}

/** Tools the child never gets, so a child cannot spawn children. */
export const EXCLUDED_TOOLS = ["subagent"];

export function childSessionDir(parentSessionFile: string): string {
  return path.join(path.dirname(parentSessionFile), path.basename(parentSessionFile).replace(/\.jsonl$/i, ""));
}

export class Child {
  readonly id: string;
  readonly role: string;
  readonly description: string;
  readonly task: string;
  readonly background: boolean;
  /** When the child got its place; the run time counts from here, not from the call. */
  private started = Date.now();
  status: ChildStatus = "starting";
  endedAt?: number;
  session?: AgentSession;
  sessionFile?: string;
  modelLabel?: string;
  /** Why the run failed or stopped; set when run() throws. */
  error?: string;
  /** Steering the user typed in the viewer, reported to the parent with the answer. */
  readonly steers: string[] = [];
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

  /** Snapshot taken when the child ends, because dispose() releases the session. */
  private finalMessages?: any[];
  private listeners = new Set<(event?: AgentSessionEvent) => void>();
  private unsubscribe?: () => void;
  private abortRequested = false;

  constructor(private readonly options: ChildOptions) {
    this.id = options.id;
    this.role = options.role;
    this.description = options.description;
    this.task = options.task;
    this.background = options.background;
    this.thinkingLevel = options.thinkingLevel;
    const place = options.place;
    if (place?.queued !== undefined) {
      this.status = "queued";
      this.activity = queuedActivity(place.queued);
      place.onQueuedChange = () => {
        if (this.status !== "queued") return;
        if (place.queued !== undefined) this.activity = queuedActivity(place.queued);
        this.emit();
      };
    }
  }

  /** "12s" or "3m05s" since start, frozen at the end. */
  get elapsed(): string {
    return formatElapsed((this.endedAt ?? Date.now()) - this.started);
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

  private async create(): Promise<AgentSession> {
    const o = this.options;
    const settingsManager = SettingsManager.create(o.cwd, o.agentDir);
    const resourceLoader = new DefaultResourceLoader({
      cwd: o.cwd,
      agentDir: o.agentDir,
      settingsManager,
      appendSystemPrompt: o.rolePrompt ? [o.rolePrompt] : undefined,
      extensionsOverride: (base) => ({
        ...base,
        extensions: base.extensions.filter((ext) => !o.skipExtensions(ext.resolvedPath || ext.path)),
      }),
    });
    await resourceLoader.reload();

    const sessionManager = o.parentSessionFile
      ? SessionManager.create(o.cwd, childSessionDir(o.parentSessionFile), { parentSession: o.parentSessionFile })
      : SessionManager.inMemory(o.cwd);

    const { session } = await createAgentSession({
      cwd: o.cwd,
      agentDir: o.agentDir,
      model: o.model,
      thinkingLevel: o.thinkingLevel as any,
      tools: o.tools,
      excludeTools: EXCLUDED_TOOLS,
      resourceLoader,
      sessionManager,
      settingsManager,
    });
    await session.bindExtensions({});
    // Every request of the child, summaries included, goes through its own
    // runtime (createAgentSession made one, so the parent's is not touched).
    // Patching here keeps pi's own stream function and its auth mark.
    const runtime = session.modelRuntime;
    const stream = runtime.streamSimple.bind(runtime);
    runtime.streamSimple = (model, context, options) => stream(model, context, childRequestOptions(options));
    // A name, so session lists and pi --resume show what the child was for.
    session.setSessionName(`subagent · ${this.role} · ${this.description}`);
    this.sessionFile = sessionManager.getSessionFile();
    const model = session.model;
    this.modelLabel = model ? `${model.provider}/${model.id}` : undefined;
    return session;
  }

  /** Runs the task to the end. Resolves with the final answer, or throws. */
  async run(): Promise<string> {
    try {
      if (this.status === "queued") {
        await this.options.place!.ready;
        this.status = "starting";
        this.activity = "starting";
        this.started = Date.now();
        this.emit();
      }
      if (this.abortRequested) throw new Error("aborted before start");
      const session = await this.create();
      this.session = session;
      if (this.abortRequested) throw new Error("aborted before start");
      this.unsubscribe = session.subscribe((event) => {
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
      });
      this.status = "running";
      this.emit();

      await session.prompt(this.task, { expandPromptTemplates: false });
      await session.waitForIdle();

      if (this.abortRequested) throw new Error("aborted");
      const text = session.getLastAssistantText()?.trim();
      const last = [...session.messages].reverse().find((m: any) => m.role === "assistant") as any;
      if (last?.stopReason === "error") throw new Error(last.errorMessage || "the model call failed");
      this.finish("done");
      return text || "(the sub-agent finished without a text answer)";
    } catch (err) {
      this.error = errorText(err);
      this.finish(this.abortRequested ? "aborted" : "failed");
      throw err;
    }
  }

  private finish(status: ChildStatus): void {
    this.status = status;
    this.endedAt = Date.now();
    this.activity = status;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.finalMessages = [...(this.session?.messages ?? [])];
    this.options.place?.release();
    this.emit();
    // Not awaited: a slow or hung shutdown handler of an extension must not hold
    // back the answer. endSession never throws.
    if (this.session) void endSession(this.session);
  }

  /** Steering enters after the child's current turn. */
  async steer(text: string): Promise<boolean> {
    if (!this.session || !this.running) return false;
    await this.session.steer(text);
    this.steers.push(text);
    return true;
  }

  async abort(): Promise<void> {
    this.abortRequested = true;
    this.options.place?.cancel();
    if (this.session && this.running) await this.session.abort();
  }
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

function queuedActivity(place: number): string {
  return `queued · place ${place}`;
}
