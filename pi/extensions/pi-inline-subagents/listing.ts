// Which sub-agents the widget and the view list, as pure functions so plain
// `node --test` can load them. The rules follow Claude Code's agent panel and
// /tasks list:
//
//   widget  running children, and failed or stopped ones for LINGER_MS. A child
//           that succeeds leaves at once; a hint line says it finished.
//   view    running children, and every finished one for LINGER_MS. The child
//           open in the view stays while it is open.
//
// A parent stays in a list while one of its kids is in it, so a kid's row is
// never shown without its parent. `x` in the widget sets `dismissed`, which
// removes a child from both lists. A child in neither list is dropped, so its
// messages can be freed. Its session file stays on disk.
//
// The display list is the manager's list of children the lists may show, every
// level. `kids` are a child's own children in the tree.

/** How long a finished child stays listed. */
export const LINGER_MS = 30_000;

export interface Listed {
  readonly running: boolean;
  readonly status: string;
  readonly endedAt?: number;
  readonly dismissed: boolean;
  readonly kids?: readonly Listed[];
}

function recent(c: Listed, now: number): boolean {
  return c.endedAt !== undefined && now - c.endedAt < LINGER_MS;
}

/** True when `keep` holds for the child itself or for a child under it. */
function listed(c: Listed, keep: (c: Listed) => boolean): boolean {
  return keep(c) || (c.kids ?? []).some((kid) => listed(kid, keep));
}

/** Rows below the editor. */
export function widgetRows<T extends Listed>(displayList: readonly T[], now: number): T[] {
  const keep = (c: Listed) => !c.dismissed && (c.running || (c.status !== "done" && recent(c, now)));
  return displayList.filter((c) => listed(c, keep));
}

/** Children that succeeded in the last LINGER_MS: the widget's "finished" hint. */
export function recentlyDone(displayList: readonly Listed[], now: number): number {
  return displayList.filter((c) => !c.dismissed && c.status === "done" && recent(c, now)).length;
}

/** Children the view switches between (alt+a, /agents, tab). `open` stays while it is open. */
export function viewChildren<T extends Listed>(displayList: readonly T[], now: number, open?: T): T[] {
  const keep = (c: Listed) => c === open || (!c.dismissed && (c.running || recent(c, now)));
  return displayList.filter((c) => listed(c, keep));
}
