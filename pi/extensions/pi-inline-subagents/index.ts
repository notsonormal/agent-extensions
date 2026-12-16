// pi-inline-subagents — minimal in-process sub-agents with a full-screen live view.
//
// Tools:    subagent { task, description, role?, model?, background? }
//           Foreground: the tool call waits and returns the child's final answer.
//           Background: the call returns at once; the answer arrives later as a
//           follow-up message, which starts a turn if the parent is idle.
//           subagent_send { id, message, background? } steers a running child or
//           continues a finished one; subagent_stop { id } stops it (tools.ts).
// Tree:     this file is the manager of every sub-agent at every level. A
//           sub-agent gets the tools as customTools down to MAX_DEPTH (tree.ts);
//           the child does not load this extension.
// Widget:   one row per running sub-agent below the editor, plus failed or
//           stopped ones for 30 s; one that succeeds leaves at once, with a hint
//           line. ↓ on an empty input selects a row, Enter opens it, x stops or
//           hides it. A click opens it in fullscreen mode.
// View:     alt+a or /agents opens the newest sub-agent full screen. It lists
//           running sub-agents and those that finished in the last 30 s (see
//           listing.ts). Tab and Shift+Tab switch, Esc returns to the main
//           conversation, the bottom row steers. The view stays open when its
//           sub-agent finishes. Both list the tree, a kid indented under its parent.
// Status:   while background children run and the parent is idle, the terminal
//           status (OSC 7501) stays "working", so Herdr does not show the tab as done.
// Limit:    at most 5 sub-agents per provider run at once over every pi process,
//           delegates of pi-herdr-delegate included; the rest wait in order
//           (run-limit.ts).
// Roles:    ~/.pi/agent/agents/*.md and .pi/agents/*.md (see roles.ts).
// Sessions: each child writes a normal pi session file under the parent's
//           session folder, with parentSession in its header.

import { type ExtensionAPI, type ExtensionContext, getAgentDir } from "@earendil-works/pi-coding-agent";
import { type Component, type EditorComponent, isKeyRelease, matchesKey, type TUI, TuiAltScreen, TuiMainScreen } from "@earendil-works/pi-tui";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { JOBS_ROOT } from "../pi-herdr-delegate/lib.ts";
import { BackgroundAnswers } from "./answers.ts";
import { ANSWER_TYPE, type Child, stopSubtree } from "./child.ts";
import { answersText } from "./format.ts";
import { recentlyDone, viewChildren, widgetRows } from "./listing.ts";
import { loadRoles, type Role } from "./roles.ts";
import { RunLimit } from "./run-limit.ts";
import { type ListKey, selectKey } from "./selection.ts";
import { skipInChild } from "./skip.ts";
import { type Caller, type Manager, subagentTools } from "./tools.ts";
import { treeOrder } from "./tree.ts";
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

/** True when pi's main editor has focus and is empty, with no overlay, dialog or autocomplete. */
function editorReady(tui: TUI): boolean {
  // The TUI interface does not declare focus or the overlay stack. pi's two screens do
  // (their base class TuiBase), and pi gives extensions its own pi-tui module.
  if (!(tui instanceof TuiMainScreen || tui instanceof TuiAltScreen)) return false;
  if (tui.hasOverlayEntries) return false;
  const focused = tui.getFocusedComponent();
  if (!isEditor(focused) || focused.getText() !== "") return false;
  // pi's Editor has isShowingAutocomplete; the EditorComponent interface does not.
  return !("isShowingAutocomplete" in focused && typeof focused.isShowingAutocomplete === "function" && focused.isShowingAutocomplete());
}

function isEditor(component: Component | null): component is EditorComponent {
  return component !== null && "getText" in component && typeof component.getText === "function";
}

function describeRoles(roles: Map<string, Role>): string {
  if (!roles.size) return "No named roles are defined; omit role.";
  return [...roles.values()]
    .map((r) => `- ${r.name}: ${r.description || "(no description)"}${r.model ? ` [model ${r.model}]` : ""}`)
    .join("\n");
}

export default function subagents(pi: ExtensionAPI) {
  const agentDir = getAgentDir();
  /** The display list of the widget and the view, every level. Children leave it after a while (listing.ts). */
  const displayList: Child[] = [];
  /** Every sub-agent of this pi session by id, every level. Ownership and continuation read it; records stay. */
  const records = new Map<string, Child>();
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
  /** Answers of the main session's background sub-agents that have not entered its conversation yet. */
  const answers = new BackgroundAnswers(onAnswer);

  // Only for the tool description, which is fixed at load. execute() reads the role
  // files again from ctx.cwd, so a session in another folder gets that folder's roles.
  const roles = loadRoles(agentDir, process.cwd());
  const runLimit = new RunLimit(JOBS_ROOT);

  // ── widget ──────────────────────────────────────────────────────────────

  const widgetList = () => treeOrder(widgetRows(displayList, Date.now()));

  /** Children the view lists, in tree order. Drops the others from the display list, so their messages can be freed. */
  const viewList = (open = viewer?.current): Child[] => {
    const list = viewChildren(displayList, Date.now(), open);
    if (list.length < displayList.length) {
      for (const child of displayList) if (!list.includes(child)) child.forget();
      displayList.splice(0, displayList.length, ...list);
    }
    return treeOrder(list);
  };

  const refreshWidget = () => {
    if (!ui?.hasUI) return;
    viewList();
    const list = widgetList();
    if (!list.length && !recentlyDone(displayList, Date.now())) {
      selected = undefined;
      if (widgetMounted) ui.ui.setWidget(WIDGET, undefined);
      widgetMounted = false;
      if (ticker && !displayList.some((c) => c.running)) {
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
            rows: widgetList,
            finished: () => recentlyDone(displayList, Date.now()),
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
    const rows = widgetList();
    const key: ListKey = (["down", "up", "enter", "x", "escape"] as const).find((k) => matchesKey(data, k)) ?? "other";
    const result = selectKey(selected, rows.length, key, selected === undefined && editorReady(tui));
    const before = selected;
    selected = result.selected;
    const child = result.index === undefined ? undefined : rows[result.index];
    if (child && result.action === "open" && ui) void openViewer(ui, child);
    if (child && result.action === "stop") {
      if (child.running) void stopSubtree(child, "user");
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
    // A deeper sub-agent runs only under a running one of level 1, so level 1 counts.
    const busy = displayList.filter((c) => c.depth === 1 && c.running && c.background).length;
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
    const list = viewList(pick);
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
          (viewer = new SubagentViewer({ tui, theme, keybindings, cwd: ctx.cwd, list: viewList, start, done: () => done() })),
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

  pi.on("agent_settled", (event) => {
    setTimeout(reportBusy, 0);
    deliverAfterRun(event.aborted);
  });

  // A compaction while idle keeps isIdle() false, so an answer that came meanwhile was held.
  pi.on("session_compact", () => {
    setTimeout(onAnswer, 0);
  });

  // Background answers that came during a turn enter at its end, before the next model call.
  pi.on("turn_end", (event) => {
    if (event.outcome !== "completed") return undefined;
    const content = takeAnswersText();
    if (!content) return undefined;
    return { entries: [...event.entries, { type: "custom_message", customType: ANSWER_TYPE, content, display: true }], continue: true };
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
    // Clear ui and the box first: aborting a background child settles its answer,
    // which must not enter the session that is closing, nor the next one.
    ui = undefined;
    answers.reset();
    stopKeys?.();
    stopKeys = undefined;
    const roots = [...records.values()].filter((c) => !c.parent && c.running);
    await Promise.allSettled(roots.map((c) => stopSubtree(c, "user")));
  });

  // ── tools ───────────────────────────────────────────────────────────────

  const manager: Manager = {
    agentDir,
    runLimit,
    records,
    nextId: () => `a${++counter}`,
    rolesText: describeRoles(roles),
    skipExtension,
    show(child) {
      if (!records.has(child.id)) {
        records.set(child.id, child);
        child.on(() => refreshWidget());
      }
      if (!displayList.includes(child)) displayList.push(child);
      ensureTicker();
      refreshWidget();
    },
  };

  /** The main session as the caller of its sub-agents (level 0). */
  const mainCaller: Caller = {
    depth: 0,
    self: undefined,
    stopsAs: "user",
    activeTools: () => pi.getActiveTools(),
    registeredTools: () => pi.getAllTools().map((tool) => ({ name: tool.name, extensionPath: tool.sourceInfo.path })),
    thinking: () => pi.getThinkingLevel(),
    get sessionFile() {
      return ui?.sessionManager.getSessionFile();
    },
    awaitBackground: (child, answer) => {
      answers.expect(child.id, answer);
      void answer.then(refreshWidget, refreshWidget);
    },
    takeAnswers: (id) => answers.takeFor(id),
    // The main session holds no place in the run limit.
    whileWaiting: (wait) => wait(),
  };

  for (const tool of subagentTools(manager, mainCaller)) pi.registerTool(tool);

  /** The held answers as one message, taken from the box; undefined when none came. */
  function takeAnswersText(): string | undefined {
    const arrived = answers.take();
    if (!arrived.length) return undefined;
    return answersText(
      arrived.map((a) => a.text),
      answers.comingIds,
      false,
    );
  }

  /** An answer that comes while the main session is idle starts a turn; during a run, turn_end takes it in. */
  function onAnswer(): void {
    if (ui?.isIdle()) deliverNow({ triggerTurn: true });
  }

  /**
   * What a run left in the box: answers that came after its last completed turn.
   * After Esc they wait for the user's next message instead of starting a turn.
   */
  function deliverAfterRun(aborted: boolean): void {
    deliverNow(aborted ? { deliverAs: "nextTurn" } : { triggerTurn: true });
  }

  function deliverNow(options: { triggerTurn: true } | { deliverAs: "nextTurn" }): void {
    if (!ui) return; // the parent session ended
    const content = takeAnswersText();
    if (content) pi.sendMessage({ customType: ANSWER_TYPE, content, display: true }, options);
  }
}
