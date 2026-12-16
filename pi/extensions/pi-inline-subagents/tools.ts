// The four sub-agent tools: subagent (start), subagent_send (steer or continue),
// subagent_wait (wait for background answers) and subagent_stop. One factory makes them for a Caller: the main session
// (index.ts registers its set) or a sub-agent that gets the subagent tool, which is
// only below the last level (depth < MAX_DEPTH; child.ts passes its set as
// customTools). Every set calls into the same manager, so the whole tree has
// one registry, one id counter and one run limit.

import { defineTool, type ExtensionContext, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

import { MAX_RUNNING_JOBS } from "../pi-herdr-delegate/lib.ts";
import { Child, stopSubtree } from "./child.ts";
import {
  childLabel as label,
  endText,
  errorText,
  modelId,
  noPlaceText,
  type Source,
  unregisteredToolsText,
  waitText,
  withEarlierAnswers,
  withSteers,
} from "./format.ts";
import type { BackgroundAnswers } from "./answers.ts";
import { loadRoles } from "./roles.ts";
import type { RunLimit } from "./run-limit.ts";
import { loadableTools, MAX_DEPTH, notOwnChildText, ownChild, type RegisteredTool, toolsForChild } from "./tree.ts";

/** Who calls a sub-agent tool: the main session (depth 0) or a sub-agent. */
export interface Caller {
  readonly depth: number;
  /** The calling sub-agent; undefined for the main session. */
  readonly self?: Child;
  /** Who a stop through the caller's aborted tool call counts as: the user for the main session (Esc), the parent for a sub-agent. */
  readonly stopsAs: Source;
  /** The caller's active tools now: a child without a role list starts with them. */
  activeTools(): string[];
  /** Every tool registered in the caller, active or not, with its extension: a child gets no tool outside them. */
  registeredTools(): RegisteredTool[];
  thinking(): string | undefined;
  /** The caller's session file; the child's file goes in a folder named after it. */
  readonly sessionFile?: string;
  /**
   * Takes the answer of a background run when it settles. undefined means there is
   * nothing to tell (the caller stopped the child itself).
   */
  awaitBackground(child: Child, answer: Promise<string | undefined>): void;
  /**
   * The caller's background answers that are not yet in its conversation. A tool
   * result that carries an answer takes it from here, so it is not delivered again.
   */
  readonly answers: BackgroundAnswers;
  /** Runs `wait` while the caller waits on a child; a sub-agent gives its place in the run limit up meanwhile. */
  whileWaiting<T>(wait: () => Promise<T>, label: string): Promise<T>;
}

/** What the tools need from the manager in index.ts. */
export interface Manager {
  readonly agentDir: string;
  readonly runLimit: RunLimit;
  /** Every sub-agent of this pi session, at every level, by id. Records stay after the end. */
  readonly records: ReadonlyMap<string, Child>;
  /** A new id, unique over the whole tree. */
  nextId(): string;
  /** The role list for the tool description, read at load. */
  readonly rolesText: string;
  skipExtension(resolvedPath: string): boolean;
  /** Records a new child, and lists a new or continued one in the widget and the view. */
  show(child: Child): void;
}

type Text = { content: { type: "text"; text: string }[]; details: { id: string; background: boolean } };

/** One run of a child that a tool call asked for. */
interface RunRequest {
  child: Child;
  background: boolean;
  verb: "Started" | "Continued";
  run: () => Promise<string>;
  /** A line the call's result ends with, such as the role's unregistered tools. */
  note?: string;
  /** Answers of the child's last run that had not reached the caller; the result starts with them. */
  earlier?: readonly string[];
}

/** What the tool call gives a foreground run: Esc, and live updates of its row. */
interface ToolCall {
  signal?: AbortSignal;
  onUpdate?: (result: Text) => void;
}

/** How a background answer reaches the caller: the end of every background start result. */
const BACKGROUND_ANSWER_TEXT =
  "Its answer enters your conversation by itself at your next pause between tool calls. If you cannot go on without it, call subagent_wait. Never sleep in bash to wait for it.";

/** Default and longest wait of subagent_wait, in seconds. */
const WAIT_DEFAULT_S = 600;
const WAIT_MAX_S = 3600;

const continueHint = (child: Child) => `Continue it with subagent_send("${child.id}", …).`;

function startDescription(manager: Manager, caller: Caller): string {
  const depth = caller.depth + 1;
  return [
    "Run a task in a separate sub-agent with its own context window. The sub-agent has the same tools and",
    "project instructions as you unless its role lists its own tools.",
    depth < MAX_DEPTH
      ? `A sub-agent can start its own sub-agents, up to ${MAX_DEPTH} levels below the main session. The run limit counts every level.`
      : `Your sub-agents are at level ${depth}, the deepest: they cannot start sub-agents.`,
    "The task text is all it knows: include every path, constraint and expected output format.",
    "Foreground (default): waits and returns the sub-agent's final answer and its id.",
    "background: true returns at once. Its answer enters your conversation by itself at your next pause",
    "between tool calls, or as a new turn when you are idle; subagent_wait waits for it. Use it for long work",
    "you do not need before your next step. Several subagent calls in one message run in parallel, but at most",
    `${MAX_RUNNING_JOBS} sub-agents per provider run at once over every pi session on the machine; the rest wait`,
    "in the queue of their provider and start in the order they were asked for.",
    "A sub-agent with a question finishes with the question as its answer: continue it with subagent_send.",
    "Start sub-agents only with this tool. Never start pi or another agent from bash.",
    "",
    "Roles:",
    manager.rolesText,
  ].join("\n");
}

/** The tool definitions of `caller`, bound to `manager`. */
export function subagentTools(manager: Manager, caller: Caller): ToolDefinition[] {
  const start = defineTool({
    name: "subagent",
    label: "Sub-agent",
    description: startDescription(manager, caller),
    promptSnippet: "Delegate a self-contained task to a sub-agent (foreground or background)",
    promptGuidelines: [
      "Use subagent for self-contained work that would flood your context, such as broad searches or independent audits; give it a complete task description.",
    ],
    parameters: Type.Object({
      description: Type.String({ description: "Short label, 3-6 words, shown to the user" }),
      task: Type.String({ description: "Complete instructions for the sub-agent" }),
      role: Type.Optional(Type.String({ description: "Named role to use" })),
      model: Type.Optional(Type.String({ description: "Model override as provider/id" })),
      background: Type.Optional(Type.Boolean({ description: "Return at once and deliver the answer later" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      const { child, note } = newChild(manager, caller, params, ctx);
      const request = { child, background: params.background === true, verb: "Started" as const, run: () => child.run(), note };
      return runAndAnswer(caller, request, { signal, onUpdate });
    },
  });

  const wait = defineTool({
    name: "subagent_wait",
    label: "Wait for sub-agents",
    description: [
      "Wait until background sub-agents you started have answered, or until the timeout ends, and get their answers.",
      "ids: the sub-agents to wait for; without it, every background sub-agent of yours that runs or has an answer",
      "waiting. The result holds every answer that came, also of sub-agents you did not name. A timeout does not",
      "stop the sub-agents. Without this tool, an answer still enters your conversation by itself at your next",
      "pause between tool calls, so call it only when you cannot go on without the answers.",
    ].join("\n"),
    promptSnippet: "Wait for background sub-agents to answer, with a timeout",
    parameters: Type.Object({
      ids: Type.Optional(Type.Array(Type.String(), { description: "Sub-agent ids, such as a3" })),
      timeout: Type.Optional(
        Type.Number({ description: `Seconds to wait at most; default ${WAIT_DEFAULT_S}, at most ${WAIT_MAX_S}`, minimum: 1 }),
      ),
    }),
    async execute(_toolCallId, params, signal) {
      const box = caller.answers;
      const ids = params.ids?.length ? [...new Set(params.ids)] : [...new Set([...box.comingIds, ...box.heldIds])];
      for (const id of ids) {
        if (!ownChild(manager.records, caller.self, id)) throw new Error(notOwnChildText(manager.records, caller.self, id));
      }
      const seconds = Math.min(Math.max(params.timeout ?? WAIT_DEFAULT_S, 1), WAIT_MAX_S);
      const coming = ids.filter((id) => box.comingIds.includes(id));
      if (coming.length) await caller.whileWaiting(() => box.waitFor(coming, seconds * 1000, signal), coming.join(", "));
      if (signal?.aborted) throw new Error("The wait was stopped.");
      return { content: [{ type: "text" as const, text: waitText(ids, box.take(), box.comingIds, seconds) }], details: { ids } };
    },
  });

  const send = defineTool({
    name: "subagent_send",
    label: "Message sub-agent",
    description: [
      "Send a message to a sub-agent you started, by its id.",
      "A running sub-agent gets it after its current step (steering); its answer still comes as before.",
      "A finished sub-agent is continued in its own conversation with the message, so it remembers its task:",
      "use it to answer a question it finished with, or to ask for more. Foreground by default;",
      "background: true returns at once and delivers the new answer later as a message.",
      "You can only message your own sub-agents.",
    ].join("\n"),
    promptSnippet: "Steer a running sub-agent, or continue a finished one, by its id",
    parameters: Type.Object({
      id: Type.String({ description: "The sub-agent's id, such as a3" }),
      message: Type.String({ description: "The message" }),
      background: Type.Optional(Type.Boolean({ description: "Continue a finished sub-agent in the background" })),
    }),
    async execute(_toolCallId, params, signal, onUpdate) {
      const child = ownChild(manager.records, caller.self, params.id);
      if (!child) throw new Error(notOwnChildText(manager.records, caller.self, params.id));
      if (child.running) {
        if (!(await child.steer(params.message, "parent"))) {
          throw new Error(`${child.id} has not started yet: it waits for a place in the run limit. Send the message when it runs, or stop it.`);
        }
        return text(child, `Sent to ${label(child)}. It gets the message after its current step.`);
      }
      // Throws before anything of the child changed when its session cannot be opened.
      const session = child.reopen();
      manager.show(child);
      // An answer of its last run that has not reached the caller yet goes in this
      // result, so it does not arrive again later as a message of its own.
      const request = {
        child,
        background: params.background === true,
        verb: "Continued" as const,
        run: () => child.continue(params.message, session),
        earlier: caller.answers.takeFor(child.id).map((a) => a.text),
      };
      return runAndAnswer(caller, request, { signal, onUpdate });
    },
  });

  const stop = defineTool({
    name: "subagent_stop",
    label: "Stop sub-agent",
    description: "Stop a sub-agent you started, by its id, and every sub-agent under it. It gives no answer. You can only stop your own sub-agents.",
    promptSnippet: "Stop a sub-agent you started, and every sub-agent under it",
    parameters: Type.Object({
      id: Type.String({ description: "The sub-agent's id, such as a3" }),
    }),
    async execute(_toolCallId, params) {
      const child = ownChild(manager.records, caller.self, params.id);
      if (!child) throw new Error(notOwnChildText(manager.records, caller.self, params.id));
      if (!child.running) return text(child, `${label(child)} already ended (${child.status}).`);
      const count = await stopSubtree(child, "parent");
      const under = count - 1;
      return text(child, `Stopped ${label(child)}${under ? ` and ${under} sub-agent${under === 1 ? "" : "s"} under it` : ""}.`);
    },
  });

  return [start, send, wait, stop];
}

function text(child: Child, value: string): Text {
  return { content: [{ type: "text", text: value }], details: { id: child.id, background: child.background } };
}

function newChild(
  manager: Manager,
  caller: Caller,
  params: { description: string; task: string; role?: string; model?: string; background?: boolean },
  ctx: ExtensionContext,
): { child: Child; note: string } {
  const roles = loadRoles(manager.agentDir, ctx.cwd);
  const role = params.role ? roles.get(params.role) : undefined;
  if (params.role && !role) {
    throw new Error(`Unknown role "${params.role}". Known roles: ${[...roles.keys()].join(", ") || "none"}`);
  }

  const modelSpec = params.model ?? role?.model;
  let model = ctx.model;
  if (modelSpec) {
    const slash = modelSpec.indexOf("/");
    const found = slash > 0 ? ctx.modelRegistry.find(modelSpec.slice(0, slash), modelSpec.slice(slash + 1)) : undefined;
    if (!found) {
      throw new Error(`Model "${modelSpec}" was not found. Use provider/id, or omit model to use ${ctx.model ? modelId(ctx.model) : "pi's default"}.`);
    }
    model = found;
  }

  const depth = caller.depth + 1;
  const parent = loadableTools(caller.activeTools(), caller.registeredTools(), (p) => manager.skipExtension(p));
  const tools = toolsForChild(parent, role, depth);
  const child = new Child({
    id: manager.nextId(),
    parent: caller.self,
    depth,
    role: role?.name ?? "general",
    description: params.description,
    task: params.task,
    background: params.background === true,
    cwd: ctx.cwd,
    agentDir: manager.agentDir,
    parentSessionFile: caller.sessionFile,
    model,
    thinkingLevel: role?.thinking ?? caller.thinking(),
    tools,
    rolePrompt: role?.prompt,
    skipExtensions: (p) => manager.skipExtension(p),
    runLimit: manager.runLimit,
    // The tools and the prompt follow what the child gets, not its level alone (subagentPrompt).
    subagentTools: tools.allowed.includes("subagent") ? (self) => subagentTools(manager, self) : undefined,
  });
  manager.show(child);
  return { child, note: unregisteredToolsText(child.role, tools.unregistered) };
}

/** The text of every result of the call: after the child's earlier answers, and with the request's note as its last line. */
function resultText(request: RunRequest, value: string): string {
  return withEarlierAnswers(request.earlier ?? [], request.note ? `${value}\n\n${request.note}` : value);
}

/**
 * Takes a place and runs the child, foreground or background. A sub-agent caller
 * gives its own place up while it waits on a foreground child.
 */
async function runAndAnswer(caller: Caller, request: RunRequest, call: ToolCall): Promise<Text> {
  const { child, background, verb, run } = request;
  if (background) {
    let queued: number | undefined;
    try {
      queued = await child.prepareRun(true);
    } catch (err) {
      // The error must still carry the earlier answers the request took from the box.
      throw new Error(resultText(request, errorText(err)));
    }
    const answer = run().then(
      (text) => withSteers(`Background sub-agent ${label(child)} finished.\n\n${text}\n\n${continueHint(child)}`, child.takeSteers()),
      // A child its parent stopped itself gives no answer: the parent knows.
      () => (child.status === "aborted" && child.stoppedBy === "parent" ? undefined : withSteers(endText(child, true), child.takeSteers())),
    );
    caller.awaitBackground(child, answer);
    const started = queued
      ? `Queued background sub-agent ${label(child)} at place ${queued} in its provider's queue: at most ${MAX_RUNNING_JOBS} agents of a provider run at once over all pi sessions. It starts when its turn comes.`
      : `${verb} background sub-agent ${label(child)}.`;
    return text(child, resultText(request, `${started} ${BACKGROUND_ANSWER_TEXT}`));
  }

  const { signal, onUpdate } = call;
  // Esc in the main session, or the caller being stopped, stops the child and its subtree.
  const onAbort = () => void stopSubtree(child, caller.stopsAs);
  signal?.addEventListener("abort", onAbort, { once: true });
  let lastUpdate = 0;
  const update = () => onUpdate?.(text(child, `${label(child)}: ${child.activity} (${child.elapsed})`));
  const stop = child.on(() => {
    const now = Date.now();
    if (now - lastUpdate < 500) return;
    lastUpdate = now;
    update();
  });
  // The run's result, kept outside the wait: the caller's claim of its place after the wait can fail, and the result must still reach it.
  let result = undefined as { answer: string } | { failure: string } | undefined;
  try {
    await caller.whileWaiting(async () => {
      if ((await child.prepareRun(false)) !== undefined) update();
      // prepareRun clears a stop from before the run, so an Esc meanwhile is applied here.
      if (signal?.aborted) await child.abort(caller.stopsAs);
      result = await run().then(
        (answer) => ({ answer: `${withSteers(answer, child.takeSteers())}\n\n(Sub-agent ${child.id}. ${continueHint(child)})` }),
        () => ({ failure: withSteers(endText(child, false), child.takeSteers()) }),
      );
    }, child.id);
  } catch (err) {
    // No result: prepareRun failed, and its error says why.
    if (!result) throw new Error(resultText(request, errorText(err)));
    const told = "answer" in result ? result.answer : result.failure;
    throw new Error(resultText(request, `${told}\n\n(${noPlaceText(err)})`));
  } finally {
    stop();
    signal?.removeEventListener("abort", onAbort);
  }
  // whileWaiting resolved, so the wait set the result.
  const done = result!;
  if ("failure" in done) throw new Error(resultText(request, done.failure));
  return text(child, resultText(request, done.answer));
}
