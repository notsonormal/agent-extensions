// The live list of sub-agents below the editor, one row per child that runs, or
// that failed or was stopped in the last 30 s (listing.ts). A child that succeeds
// leaves at once, and a hint line points to the view for 30 s, as in Claude Code.
//
// It is a component, not a string array, because pi cuts string widgets at ten
// lines. Selection works like Claude Code's agent panel: ↓ in an empty editor
// selects the first row, ↑/↓ move, Enter opens the view, x stops a running child
// or hides a finished one, Esc leaves. In fullscreen mode a click opens a row.
// index.ts owns the key handling (a terminal input listener); this file draws.
// The rows come in tree order, and a kid is indented under its parent.

import { type Component, truncateToWidth, type TuiMouseEvent } from "@earendil-works/pi-tui";

import type { Child } from "./child.ts";

export interface WidgetOptions {
  theme: any;
  rows: () => Child[];
  /** Children that succeeded in the last 30 s, for the hint line. */
  finished: () => number;
  /** Index of the selected row, or undefined when the editor has the keys. */
  selected: () => number | undefined;
  viewKey: string;
  open: (child: Child) => void;
}

function modelId(label?: string): string {
  return label ? label.slice(label.indexOf("/") + 1) : "";
}

export function rowText(child: Child, theme: any): { name: string; info: string } {
  const mark = child.running
    ? theme.fg("accent", "●")
    : child.status === "done"
      ? theme.fg("success", "✓")
      : theme.fg("error", "✗");
  const info = [
    modelId(child.modelLabel),
    child.running ? child.activity : child.status,
    child.toolCalls ? `${child.toolCalls} tool${child.toolCalls === 1 ? "" : "s"}` : "",
    child.contextLabel,
    child.elapsed,
  ].filter(Boolean);
  const indent = child.depth > 1 ? `${"  ".repeat(child.depth - 2)}└ ` : "";
  return { name: `${indent}${mark} ${child.id} ${child.role} · ${child.description}`, info: info.join(" · ") };
}

export class SubagentWidget implements Component {
  constructor(private readonly o: WidgetOptions) {}

  render(width: number): string[] {
    const t = this.o.theme;
    const rows = this.o.rows();
    const selected = this.o.selected();
    const lines = rows.map((child, i) => {
      const { name, info } = rowText(child, t);
      const pick = i === selected;
      const prefix = pick ? t.fg("accent", "› ") : "  ";
      const body = `${pick ? t.bold(name) : name}  ${t.fg("dim", info)}`;
      return truncateToWidth(prefix + body, width);
    });
    const current = selected === undefined ? undefined : rows[selected];
    const done = this.o.finished();
    const hint =
      current !== undefined
        ? `↑/↓ move · enter watch · x ${current.running ? "stop" : "hide"} · esc back`
        : rows.length
          ? `↓ on an empty input selects · ${this.o.viewKey} or /agents watches`
          : `✓ ${done} sub-agent${done === 1 ? "" : "s"} finished · ${this.o.viewKey} or /agents to see ${done === 1 ? "it" : "them"}`;
    lines.push(truncateToWidth(t.fg("dim", `  ${hint}`), width));
    return lines;
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.button !== "left") return undefined;
    const child = this.o.rows()[event.y];
    if (!child) return undefined;
    if (event.type === "click") this.o.open(child);
    // The press must be handled too, so the click comes back to this component.
    return event.type === "press" || event.type === "click" ? { handled: true } : undefined;
  }

  invalidate(): void {}
}
