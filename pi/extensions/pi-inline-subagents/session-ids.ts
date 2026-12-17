// Tells extensions in the child that their session is a sub-agent's, which runs in the
// parent's process. Env and TTY checks do not see it. Pure, so `node --test` can load it.
//
// The contract: `globalThis[Symbol.for("pi.subagentSessionIds")]` is a Set of the session
// ids of the live sub-agent sessions. An id is in it before the session's extensions start
// and until the session ends. pi-session-search reads it: a marked session registers its
// three tools but answers them from the parent's index, with no index, sync or primer of
// its own.

const SLOT = Symbol.for("pi.subagentSessionIds");

function ids(): Set<string> {
  const g = globalThis as unknown as Record<symbol, Set<string> | undefined>;
  return (g[SLOT] ??= new Set<string>());
}

/** Live sessions per id: a continued child can make a new session with the id of the one that is still ending. */
const live = new Map<string, number>();

/** Marks a session id as a sub-agent's. Call before the session's extensions start; pair each call with one unmark. */
export function markSubagentSession(sessionId: string): void {
  live.set(sessionId, (live.get(sessionId) ?? 0) + 1);
  ids().add(sessionId);
}

/** Withdraws one mark when a session has ended; the id leaves the set with its last mark. */
export function unmarkSubagentSession(sessionId: string): void {
  const n = (live.get(sessionId) ?? 0) - 1;
  if (n > 0) {
    live.set(sessionId, n);
    return;
  }
  live.delete(sessionId);
  ids().delete(sessionId);
}
