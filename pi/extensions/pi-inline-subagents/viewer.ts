// Full-screen view of one sub-agent's conversation, drawn with pi's own message
// components so it looks like the main UI. It is an overlay because, in fullscreen
// mode, only a focused overlay receives PgUp/PgDn before the parent transcript
// (see @gotgenes/pi-subagents docs/decisions/0012).
//
// Layout, top to bottom: a title row (who and what now), a rule, the transcript, a
// rule, the steer input (or a read-only note once the child ended), a rule, a stats
// row in the format of pi's footer (tokens, context, model, thinking), and a key-hint
// row. The transcript follows the bottom until the user scrolls up.

import {
  AssistantMessageComponent,
  createBashToolDefinition,
  createEditToolDefinition,
  createFindToolDefinition,
  createGrepToolDefinition,
  createLsToolDefinition,
  createReadToolDefinition,
  createWriteToolDefinition,
  getMarkdownTheme,
  ToolExecutionComponent,
  UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import {
  type Component,
  Container,
  Input,
  matchesKey,
  Spacer,
  type TUI,
  type TuiMouseEvent,
  truncateToWidth,
  visibleWidth,
} from "@earendil-works/pi-tui";

/** Rows around the transcript: title, rule above; rule, input, rule, stats, hints below. */
const CHROME_ROWS = 7;

import type { Child } from "./child.ts";
import { errorText, formatTokens } from "./format.ts";

const BUILT_IN: Record<string, (cwd: string) => any> = {
  read: createReadToolDefinition,
  bash: createBashToolDefinition,
  edit: createEditToolDefinition,
  write: createWriteToolDefinition,
  grep: createGrepToolDefinition,
  find: createFindToolDefinition,
  ls: createLsToolDefinition,
};

function rendererFor(child: Child, name: string, cwd: string): any {
  const own = child.session?.getToolDefinition?.(name);
  const builtIn = BUILT_IN[name]?.(cwd);
  if (!own) return builtIn;
  if (!builtIn) return own;
  return { ...own, renderCall: own.renderCall ?? builtIn.renderCall, renderResult: own.renderResult ?? builtIn.renderResult };
}

function userText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .filter((block: any) => block?.type === "text")
    .map((block: any) => block.text)
    .join("\n");
}

/** Builds the transcript of a child as one Container of pi components. */
function buildTranscript(child: Child, streaming: any, tui: TUI, cwd: string, expanded: boolean): Container {
  const root = new Container();
  const theme = getMarkdownTheme();
  const tools = new Map<string, ToolExecutionComponent>();
  const messages: any[] = child.messages;
  if (streaming && !messages.includes(streaming)) messages.push(streaming);

  for (const message of messages) {
    // "custom": background answers of the child's own sub-agents.
    if (message.role === "user" || message.role === "custom") {
      const text = userText(message.content).trim();
      if (!text) continue;
      root.addChild(new Spacer(1));
      root.addChild(new UserMessageComponent(text, theme));
    } else if (message.role === "assistant") {
      root.addChild(new AssistantMessageComponent(message, false, theme));
      for (const block of message.content ?? []) {
        if (block.type !== "toolCall") continue;
        const tool = new ToolExecutionComponent(
          block.name,
          block.id,
          block.arguments,
          { showImages: false },
          rendererFor(child, block.name, cwd),
          tui,
          cwd,
        );
        tool.setExpanded(expanded);
        tools.set(block.id, tool);
        root.addChild(tool);
      }
    } else if (message.role === "toolResult") {
      tools.get(message.toolCallId)?.updateResult(message);
    }
  }
  return root;
}

export interface ViewerOptions {
  tui: TUI;
  theme: any;
  keybindings: any;
  cwd: string;
  /** The children to switch between, in tree order. The open child must stay in the list. */
  list: (open: Child) => Child[];
  start: Child;
  done: () => void;
}

export class SubagentViewer implements Component {
  private child: Child;

  /** The child on screen now. */
  get current(): Child {
    return this.child;
  }
  private input: Input;
  private transcript?: Container;
  private rows?: { width: number; lines: readonly string[] };
  private streaming: any;
  private offset = 0;
  private follow = true;
  private scroll = new Map<string, { offset: number; follow: boolean }>();
  private unsubscribe?: () => void;
  private pending?: ReturnType<typeof setTimeout>;
  private notice = "";
  /** Tool output expanded, as ctrl+o does in the main view. */
  private expanded = false;

  constructor(private readonly o: ViewerOptions) {
    this.child = o.start;
    this.input = new Input({
      prompt: o.theme.fg("accent", "› "),
      placeholder: "message this sub-agent (steer)…",
      placeholderStyle: (text) => o.theme.fg("dim", text),
    });
    this.input.focused = true;
    this.input.onSubmit = (value) => void this.sendSteer(value);
    this.attach();
  }

  private attach(): void {
    this.unsubscribe?.();
    this.streaming = undefined;
    this.transcript = undefined;
    this.rows = undefined;
    const saved = this.scroll.get(this.child.id);
    this.offset = saved?.offset ?? 0;
    this.follow = saved?.follow ?? true;
    this.unsubscribe = this.child.on((event: any) => {
      if (event?.type === "message_update" || event?.type === "message_start") this.streaming = event.message;
      else if (event?.type === "message_end") this.streaming = undefined;
      this.schedule();
    });
  }

  /** Rebuilding is cheap but not free; coalesce bursts of streaming events. */
  private schedule(): void {
    if (this.pending) return;
    this.pending = setTimeout(() => {
      this.pending = undefined;
      this.transcript = undefined;
      this.rows = undefined;
      this.o.tui.requestRender();
    }, 80);
  }

  private async sendSteer(value: string): Promise<void> {
    const text = value.trim();
    if (!text) return;
    try {
      const ok = await this.child.steer(text, "user");
      this.notice = ok ? "steer sent" : "this sub-agent has finished; steering is not possible";
      if (ok) this.input.setValue("");
    } catch (err) {
      this.notice = `steer failed: ${errorText(err)}`;
    }
    this.o.tui.requestRender();
  }

  private height(): number {
    return Math.max(6, this.o.tui.terminal.rows);
  }

  private body(): number {
    return this.height() - CHROME_ROWS;
  }

  private lines(width: number): readonly string[] {
    if (!this.rows || this.rows.width !== width) {
      this.transcript ??= buildTranscript(this.child, this.streaming, this.o.tui, this.o.cwd, this.expanded);
      this.rows = { width, lines: this.transcript.render(width) };
    }
    return this.rows.lines;
  }

  private scrollTo(value: number, width?: number): void {
    const total = width === undefined ? (this.rows?.lines.length ?? 0) : this.lines(width).length;
    const max = Math.max(0, total - this.body());
    this.offset = Math.min(Math.max(0, value), max);
    this.follow = this.offset >= max;
  }

  /** Left text, padding, right text, fitted to the width. The left side is cut first. */
  private spread(left: string, right: string, width: number): string {
    const fitted = truncateToWidth(left, Math.max(1, width - visibleWidth(right) - 2));
    const gap = Math.max(1, width - visibleWidth(fitted) - visibleWidth(right));
    return truncateToWidth(fitted + " ".repeat(gap) + right, width);
  }

  /** Top row: which sub-agent this is, and what it does now. */
  private title(width: number): string {
    const t = this.o.theme;
    const c = this.child;
    const list = this.o.list(this.child);
    const status = c.running
      ? t.fg("accent", `● ${c.activity}`)
      : c.status === "done"
        ? t.fg("success", "✓ done")
        : t.fg("error", `✗ ${c.status}`);
    const info = [
      c.toolCalls ? `${c.toolCalls} tool${c.toolCalls === 1 ? "" : "s"}` : "",
      c.elapsed,
      c.background ? "background" : "foreground",
      `${list.indexOf(c) + 1}/${list.length}`,
    ].filter(Boolean);
    const under = c.parent ? t.fg("dim", ` · under ${c.parent.id}`) : "";
    return this.spread(t.bold(`${c.id} ${c.role} · ${c.description}`) + under, `${status} ${t.fg("dim", `· ${info.join(" · ")}`)}`, width);
  }

  /** Bottom stats row in the format of pi's own footer: tokens and context left, model right. */
  private footer(width: number): string {
    const t = this.o.theme;
    const c = this.child;
    const u = c.usage;
    const stats = [
      u.input ? `↑${formatTokens(u.input)}` : "",
      u.output ? `↓${formatTokens(u.output)}` : "",
      u.cacheRead ? `R${formatTokens(u.cacheRead)}` : "",
      u.cacheWrite ? `W${formatTokens(u.cacheWrite)}` : "",
      u.cost ? `$${u.cost.toFixed(3)}` : "",
    ].filter(Boolean);
    let left = t.fg("dim", stats.join(" "));
    if (c.contextWindow) {
      const pct = c.contextPercent;
      const text = `${pct === undefined ? "?" : pct.toFixed(1)}%/${formatTokens(c.contextWindow)}`;
      const color = pct !== undefined && pct > 90 ? "error" : pct !== undefined && pct > 70 ? "warning" : "dim";
      left += (stats.length ? " " : "") + t.fg(color, text);
    }
    const slash = c.modelLabel?.indexOf("/") ?? -1;
    const model = c.modelLabel
      ? `(${c.modelLabel.slice(0, slash)}) ${c.modelLabel.slice(slash + 1)}${c.thinkingLevel ? ` • ${c.thinkingLevel}` : ""}`
      : "";
    return this.spread(left, t.fg("dim", model), width);
  }

  render(width: number): string[] {
    const all = this.lines(width);
    const body = this.body();
    if (this.follow) this.offset = Math.max(0, all.length - body);
    this.offset = Math.min(this.offset, Math.max(0, all.length - body));

    const t = this.o.theme;
    const rule = t.fg("border", "─".repeat(width));
    const out = [this.title(width), rule];
    const visible = all.slice(this.offset, this.offset + body);
    for (const line of visible) out.push(visibleWidth(line) > width ? truncateToWidth(line, width) : line);
    while (out.length < 2 + body) out.push("");

    const live = this.child.running;
    const inputRow = live
      ? (this.input.render(width)[0] ?? "")
      : t.fg("dim", `  this sub-agent has ended (${this.child.status}); its conversation is read-only`);
    out.push(rule, truncateToWidth(inputRow, width), rule, this.footer(width));

    const pct = all.length <= body ? 100 : Math.round(((this.offset + body) / all.length) * 100);
    const keys = [
      live ? "enter send" : "",
      "esc back",
      "PgUp/PgDn ↑/↓ wheel scroll",
      this.o.list(this.child).length > 1 ? "tab/shift+tab switch" : "",
      `ctrl+o ${this.expanded ? "collapse" : "expand"} tools`,
      this.follow ? "following" : `${pct}%`,
    ].filter(Boolean);
    out.push(truncateToWidth(t.fg("dim", this.notice || keys.join(" · ")), width));
    return out;
  }

  handleInput(data: string): void {
    const kb = this.o.keybindings;
    const is = (id: string) => {
      try {
        return kb.matches(data, id);
      } catch {
        return false;
      }
    };
    this.notice = "";
    const width = this.rows?.width;

    if (is("tui.select.cancel") && !this.input.getValue()) {
      this.close();
      return;
    }
    if (is("tui.select.cancel")) {
      this.input.setValue("");
    } else if (is("app.tools.expand")) {
      this.expanded = !this.expanded;
      this.invalidate();
    } else if (is("tui.select.pageUp") || is("tui.altScreen.pageUp")) {
      this.scrollTo(this.offset - this.body(), width);
    } else if (is("tui.select.pageDown") || is("tui.altScreen.pageDown")) {
      this.scrollTo(this.offset + this.body(), width);
    } else if (is("tui.select.up")) {
      this.scrollTo(this.offset - 1, width);
    } else if (is("tui.select.down")) {
      this.scrollTo(this.offset + 1, width);
    } else if (is("tui.altScreen.top")) {
      this.scrollTo(0, width);
    } else if (is("tui.altScreen.bottom")) {
      this.follow = true;
    } else if (matchesKey(data, "shift+tab")) {
      this.next(-1);
    } else if (matchesKey(data, "tab")) {
      this.next(1);
    } else if (this.child.running) {
      this.input.handleInput(data);
    }
    this.o.tui.requestRender();
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "wheel" || !event.wheelDelta) return undefined;
    this.scrollTo(this.offset + event.wheelDelta * 3, this.rows?.width);
    this.o.tui.requestRender();
    return { handled: true };
  }

  private next(step: 1 | -1): void {
    const list = this.o.list(this.child);
    if (list.length < 2) return;
    this.scroll.set(this.child.id, { offset: this.offset, follow: this.follow });
    this.child = list[(list.indexOf(this.child) + step + list.length) % list.length];
    this.attach();
  }

  private close(): void {
    this.unsubscribe?.();
    if (this.pending) clearTimeout(this.pending);
    this.o.done();
  }

  invalidate(): void {
    this.transcript = undefined;
    this.rows = undefined;
  }
}
