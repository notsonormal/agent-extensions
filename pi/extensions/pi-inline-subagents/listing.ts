// Which sub-agents the widget and the view list, as pure functions so plain
// `node --test` can load them. The rules follow Claude Code's agent panel and
// /tasks list:
//
//   widget  running children, and failed or stopped ones for LINGER_MS. A child
//           that succeeds leaves at once; a hint line says it finished.
//   view    running children, and every finished one for LINGER_MS. The child
//           open in the view stays while it is open.
//
// `x` in the widget sets `dismissed`, which removes a child from both lists.
// A child in neither list is dropped, so its messages can be freed. Its session
// file stays on disk.

/** How long a finished child stays listed. */
export const LINGER_MS = 30_000;

export interface Listed {
  readonly running: boolean;
  readonly status: string;
  readonly endedAt?: number;
  readonly dismissed: boolean;
}

function recent(c: Listed, now: number): boolean {
  return c.endedAt !== undefined && now - c.endedAt < LINGER_MS;
}

/** Rows below the editor. */
export function widgetRows<T extends Listed>(children: readonly T[], now: number): T[] {
  return children.filter((c) => !c.dismissed && (c.running || (c.status !== "done" && recent(c, now))));
}

/** Children that succeeded in the last LINGER_MS: the widget's "finished" hint. */
export function recentlyDone(children: readonly Listed[], now: number): number {
  return children.filter((c) => !c.dismissed && c.status === "done" && recent(c, now)).length;
}

/** Children the view switches between (alt+a, /agents, tab). `open` stays while it is open. */
export function viewChildren<T extends Listed>(children: readonly T[], now: number, open?: T): T[] {
  return children.filter((c) => c === open || (!c.dismissed && (c.running || recent(c, now))));
}
