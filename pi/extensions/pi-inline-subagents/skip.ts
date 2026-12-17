// Which extensions a child sub-agent must not load. Pure, so `node --test` can load it.

/** Extension folder names a child does not load. */
const SKIPPED = [
  // Terminal trackers: a child shares the parent's HC_TERMINAL_ID, so it would replace
  // the parent's record. `herdr-session` is the old name of `annotate-session`.
  "annotate-session",
  "herdr-session",
];

function norm(p: string): string {
  return p.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/**
 * True for this extension itself (no recursion), wherever it is installed, and for the
 * terminal trackers. pi-session-search is loaded: it sees the child's session id
 * (session-ids.ts) and answers its tools from the parent's index.
 * @param ownDir       folder of this extension's index.ts
 * @param resolvedPath path of the extension pi is about to load into the child
 */
export function skipInChild(ownDir: string, resolvedPath: string): boolean {
  const own = norm(ownDir) + "/";
  const p = norm(resolvedPath);
  if (p.startsWith(own) || p + "/" === own) return true;
  return SKIPPED.some((name) => p.includes(`/${name}/`) || p.endsWith(`/${name}`));
}
