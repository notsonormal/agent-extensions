// pi-inline-subagents — minimal in-process sub-agents with a full-screen live view.
//
// Tool:     subagent { task, description, role?, model?, background? }
//           Foreground: the tool call waits and returns the child's final answer.
//           Background: the call returns at once; the answer arrives later as a
//           follow-up message, which starts a turn if the parent is idle.
// Widget:   one row per running sub-agent below the editor, plus failed or
//           stopped ones for 30 s; one that succeeds leaves at once, with a hint
//           line. ↓ on an empty input selects a row, Enter opens it, x stops or
//           hides it. A click opens it in fullscreen mode.
// View:     alt+a or /agents opens the newest sub-agent full screen. It lists
//           running sub-agents and those that finished in the last 30 s (see
//           listing.ts). Tab and Shift+Tab switch, Esc returns to the main
//           conversation, the bottom row steers. The view stays open when its
//           sub-agent finishes.
// Status:   while background children run and the parent is idle, the terminal
//           status (OSC 7501) stays "working", so Herdr does not show the tab as done.
// Limit:    at most 5 sub-agents per provider run at once over every pi process,
//           delegates of pi-herdr-delegate included; the rest wait in order
//           (run-limit.ts).
// Roles:    ~/.pi/agent/agents/*.md and .pi/agents/*.md (see roles.ts).
// Sessions: each child writes a normal pi session file under the parent's
//           session folder, with parentSession in its header.

import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { isKeyRelease, matchesKey, type TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { JOBS_ROOT, MAX_RUNNING_JOBS } from "../pi-herdr-delegate/lib.ts";
import { Child } from "./child.ts";
import { recentlyDone, viewChildren, widgetRows } from "./listing.ts";
import { childTools, loadRoles, type Role } from "./roles.ts";
import { RunLimit } from "./run-limit.ts";
import { type ListKey, selectKey } from "./selection.ts";
import { skipInChild } from "./skip.ts";
import { SubagentViewer } from "./viewer.ts";
import { SubagentWidget } from "./widget.ts";

const WIDGET = "subagents";
const VIEW_KEY = "alt+a";

/** This extension's folder, wherever pi installed it (project, package clone, global). */
const OWN_DIR = path.dirname(fileURLToPath(import.meta.url));

/** The child must not load this extension (no recursion), terminal trackers or pi-session-search. */
function skipExtension(resolvedPath: string): boolean {
  return skipInChild(OWN_DIR, resolvedPath);
}

/** The answer plus any steering the user sent, so the parent knows where an instruction came from. */
function withSteers(child: Child, text: string): string {
  if (!child.steers.length) return text;
  const list = child.steers.map((s) => `- ${s}`).join("\n");
  return `${text}\n\n(The user steered this sub-agent directly while it ran:\n${list})`;
}

/** True when pi's main editor has focus and is empty, with no overlay, dialog or autocomplete. */
function editorReady(tui: TUI): boolean {
  if ((tui as any).hasOverlayEntries) return false;
  const focused: any = tui.getFocusedComponent();
  if (typeof focused?.getText !== "function" || focused.getText() !== "") return false;
  return !focused.isShowingAutocomplete?.();
}

function describeRoles(roles: Map<string, Role>): string {
  if (!roles.size) return "No named roles are defined; omit role.";
  return [...roles.values()]
    .map((r) => `- ${r.name}: ${r.description || "(no description)"}${r.model ? ` [model ${r.model}]` : ""}`)
    .join("\n");
}

export default function subagents(pi: ExtensionAPI) {
  const agentDir = getAgentDir();
  const children: Child[] = [];
  let ui: ExtensionContext | undefined;
  let ticker: ReturnType<typeof setInterval> | undefined;
  let counter = 0;
  let viewerOpen = false;
  /** The open view, so the child on screen stays listed. */
  let viewer: SubagentViewer | undefined;
  /** The TUI, from the widget factory. Needed for focus checks and status reports. */
  let tui: TUI | undefined;
  let widgetMounted = false;
  /** Selected widget row while the user picks a sub-agent; undefined otherwise. */
  let selected: number | undefined;
  let stopKeys: (() => void) | undefined;

  // Only for the tool description, which is fixed at load. execute() reads the role
  // files again from ctx.cwd, so a session in another folder gets that folder's roles.
  const roles = loadRoles(agentDir, process.cwd());
  const runLimit = new RunLimit(JOBS_ROOT);

  // ── widget ──────────────────────────────────────────────────────────────

  const visibleChildren = () => widgetRows(children, Date.now());

  /** Children the view lists. Drops the others, so their messages can be freed. */
  const listedChildren = (open = viewer?.current): Child[] => {
    const list = viewChildren(children, Date.now(), open);
    if (list.length < children.length) children.splice(0, children.length, ...list);
    return list;
  };

  const refreshWidget = () => {
    if (!ui?.hasUI) return;
    listedChildren();
    const list = visibleChildren();
    if (!list.length && !recentlyDone(children, Date.now())) {
      selected = undefined;
      if (widgetMounted) ui.ui.setWidget(WIDGET, undefined);
      widgetMounted = false;
      if (ticker && !children.some((c) => c.running)) {
        clearInterval(ticker);
        ticker = undefined;
      }
      return;
    }
    if (selected !== undefined) selected = Math.min(selected, list.length - 1);
    if (!widgetMounted) {
      widgetMounted = true;
      ui.ui.setWidget(
        WIDGET,
        (t, theme) => {
          tui = t;
          return new SubagentWidget({
            theme,
            rows: visibleChildren,
            finished: () => recentlyDone(children, Date.now()),
            selected: () => selected,
            viewKey: VIEW_KEY,
            open: (child) => ui && void openViewer(ui, child),
          });
        },
        { placement: "belowEditor" },
      );
    }
    tui?.requestRender();
  };

  /** Keys for the widget selection. Runs before pi's editor sees the key. */
  const onKey = (data: string): { consume: boolean } | undefined => {
    if (viewerOpen || !tui || isKeyRelease(data)) return undefined;
    if (selected === undefined && !matchesKey(data, "down")) return undefined; // the common case: typing
    const rows = visibleChildren();
    const key: ListKey = (["down", "up", "enter", "x", "escape"] as const).find((k) => matchesKey(data, k)) ?? "other";
    const result = selectKey(selected, rows.length, key, selected === undefined && editorReady(tui));
    const before = selected;
    selected = result.selected;
    const child = result.index === undefined ? undefined : rows[result.index];
    if (child && result.action === "open" && ui) void openViewer(ui, child);
    if (child && result.action === "stop") {
      if (child.running) void child.abort();
      else child.dismissed = true;
      refreshWidget();
    }
    if (before !== selected || result.action) tui.requestRender();
    return result.consume ? { consume: true } : undefined;
  };

  /**
   * pi reports "done" or "idle" when the parent's run settles. While background
   * children still work, report "working" instead. pi writes its own status right
   * after the extensions' agent_settled handlers, so this waits one tick. The next
   * parent turn (for example the delivered result) makes pi report again.
   */
  const reportBusy = () => {
    const busy = children.filter((c) => c.running && c.background).length;
    if (!busy || !tui || !ui) return;
    tui.terminal.setProgramStatus({ state: "working", app: "pi", message: `${busy} sub-agent${busy === 1 ? "" : "s"} running` });
  };

  const ensureTicker = () => {
    ticker ??= setInterval(refreshWidget, 1000);
  };

  // ── viewer ──────────────────────────────────────────────────────────────

  const openViewer = async (ctx: ExtensionContext, pick?: Child) => {
    if (ctx.mode !== "tui") {
      ctx.ui.notify("The sub-agent view needs the interactive TUI", "error");
      return;
    }
    if (viewerOpen) return;
    const list = listedChildren(pick);
    if (!list.length) {
      ctx.ui.notify("No sub-agent is running or finished in the last 30 seconds", "info");
      return;
    }
    const start = pick ?? [...list].reverse().find((c) => c.running) ?? list[list.length - 1];
    viewerOpen = true;
    selected = undefined;
    try {
      await ctx.ui.custom<void>(
        (tui, theme, keybindings, done) =>
          (viewer = new SubagentViewer({ tui, theme, keybindings, cwd: ctx.cwd, children: listedChildren, start, done: () => done() })),
        {
          overlay: true,
          overlayOptions: { anchor: "top-left", row: 0, col: 0, width: "100%", maxHeight: "100%", margin: 0 },
        },
      );
    } finally {
      viewerOpen = false;
      viewer = undefined;
      refreshWidget();
    }
  };

  pi.registerShortcut(VIEW_KEY, {
    description: "Watch sub-agents full screen",
    handler: async (ctx) => openViewer(ctx),
  });

  pi.on("agent_settled", () => {
    setTimeout(reportBusy, 0);
  });

  pi.registerCommand("agents", {
    description: "Watch sub-agents full screen",
    handler: async (_args, ctx) => openViewer(ctx),
  });

  // ── lifecycle ───────────────────────────────────────────────────────────

  pi.on("session_start", (_event, ctx) => {
    ui = ctx;
    widgetMounted = false;
    stopKeys?.();
    stopKeys = ctx.mode === "tui" ? ctx.ui.onTerminalInput(onKey) : undefined;
    refreshWidget();
  });

  pi.on("session_shutdown", async () => {
    if (ticker) clearInterval(ticker);
    ticker = undefined;
    // Clear ui first: aborting a background child runs deliver(), which must not
    // send a message into the session that is closing.
    ui = undefined;
    stopKeys?.();
    stopKeys = undefined;
    await Promise.allSettled(children.filter((c) => c.running).map((c) => c.abort()));
  });

  // ── tool ────────────────────────────────────────────────────────────────

  pi.registerTool({
    name: "subagent",
    label: "Sub-agent",
    description: [
      "Run a task in a separate sub-agent with its own context window. The sub-agent has the same tools and",
      "project instructions as you unless its role limits them, and cannot start sub-agents itself.",
      "The task text is all it knows: include every path, constraint and expected output format.",
      "Foreground (default): waits and returns the sub-agent's final answer.",
      "background: true returns at once; the answer arrives later as a message. Use it for long work you",
      "do not need before your next step. Several subagent calls in one message run in parallel, but at most",
      `${MAX_RUNNING_JOBS} sub-agents per provider run at once over every pi session on the machine; the rest wait`,
      "in the queue of their provider and start in the order they were asked for.",
      "",
      "Roles:",
      describeRoles(roles),
    ].join("\n"),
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
      const current = loadRoles(agentDir, ctx.cwd);
      const role = params.role ? current.get(params.role) : undefined;
      if (params.role && !role) {
        throw new Error(`Unknown role "${params.role}". Known roles: ${[...current.keys()].join(", ") || "none"}`);
      }

      const tools = childTools(pi.getActiveTools(), role);

      const modelSpec = params.model ?? role?.model;
      let model = ctx.model;
      if (modelSpec) {
        const slash = modelSpec.indexOf("/");
        const found = slash > 0 ? ctx.modelRegistry.find(modelSpec.slice(0, slash), modelSpec.slice(slash + 1)) : undefined;
        if (!found) throw new Error(`Model "${modelSpec}" was not found. Use provider/id, or omit model to use ${ctx.model?.provider}/${ctx.model?.id}.`);
        model = found;
      }
      // With no model, pi picks its default inside the child, so the provider is unknown here and the child takes no place.
      const place = model ? await runLimit.enter(role?.name ?? "general", `${model.provider}/${model.id}`) : undefined;

      const child = new Child({
        id: `a${++counter}`,
        role: role?.name ?? "general",
        description: params.description,
        task: params.task,
        background: params.background === true,
        cwd: ctx.cwd,
        agentDir,
        parentSessionFile: ctx.sessionManager.getSessionFile(),
        model,
        thinkingLevel: role?.thinking ?? pi.getThinkingLevel(),
        tools,
        rolePrompt: role?.prompt,
        skipExtensions: skipExtension,
        place,
      });
      children.push(child);
      child.on(() => refreshWidget());
      ensureTicker();
      refreshWidget();

      const label = `${child.id} ${child.role} · ${child.description}`;

      if (child.background) {
        child.run().then(
          (answer) => deliver(child, withSteers(child, `Background sub-agent ${label} finished.\n\n${answer}`)),
          () =>
            deliver(
              child,
              withSteers(
                child,
                // A background child is only aborted by x in the sub-agent list.
                child.status === "aborted"
                  ? `Background sub-agent ${label} was stopped by the user before it finished. It gave no answer.`
                  : `Background sub-agent ${label} ${child.status}: ${child.error}`,
              ),
            ),
        );
        const started = place?.queued
          ? `Queued background sub-agent ${label} at place ${place.queued} in the ${model!.provider} queue: at most ${MAX_RUNNING_JOBS} ${model!.provider} agents run at once over all pi sessions. It starts when its turn comes.`
          : `Started background sub-agent ${label}.`;
        return {
          content: [{ type: "text", text: `${started} Its answer will arrive as a message; do not wait or poll for it.` }],
          details: { id: child.id, background: true },
        };
      }

      const onAbort = () => void child.abort();
      signal?.addEventListener("abort", onAbort, { once: true });
      let lastUpdate = 0;
      const update = () =>
        onUpdate?.({ content: [{ type: "text", text: `${label}: ${child.activity} (${child.elapsed})` }], details: { id: child.id, background: false } });
      const stop = child.on(() => {
        const now = Date.now();
        if (now - lastUpdate < 500) return;
        lastUpdate = now;
        update();
      });
      if (child.status === "queued") update();
      try {
        const answer = await child.run();
        return { content: [{ type: "text", text: withSteers(child, answer) }], details: { id: child.id, background: false } };
      } catch {
        throw new Error(`Sub-agent ${label} ${child.status}: ${child.error}`);
      } finally {
        stop();
        signal?.removeEventListener("abort", onAbort);
      }
    },
  });

  function deliver(child: Child, text: string) {
    refreshWidget();
    if (!ui) return; // the parent session ended; nothing to deliver to
    pi.sendMessage(
      {
        customType: "subagent-result",
        content: text,
        display: true,
        details: { id: child.id, status: child.status, sessionFile: child.sessionFile },
      },
      { deliverAs: "followUp", triggerTurn: true },
    );
  }
}
