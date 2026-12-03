// Read pi's replies from a session file, as Herdr Annotate (plannotator-tui,
// crates/plannotator-tui-hosts/src/pi.rs) reads them: only the messages on the
// branch pi stands on, newest first.
//
// The branch is the parentId chain from the newest entry to the root, which is
// what pi's getBranch() returns. /tree moves pi's leaf without writing to the
// file, so the annotate-session record holds `leaf` and `tip` (the newest entry
// when the leaf moved). While the newest entry is still `tip`, the branch starts
// at `leaf`; once pi has appended, it starts at the newest entry again. A chain
// that cannot be rebuilt (missing parent, cycle) gives no messages rather than
// messages from another branch.
//
// No imports and no outside names: sessions.js sends this function's source to
// `node -e` where pi runs, and Node tests import it directly.

/**
 * @param {string} text session file contents (JSON lines)
 * @param {string|null|undefined} leaf the record's leaf, `undefined` when the record has none
 * @param {string|null|undefined} tip the record's tip
 * @param {number} pick how many replies to return
 * @returns {{ name: string|null, replies: {id: string, text: string, ts: string|null}[], beforeFirst: boolean }}
 */
export function readReplies(text, leaf, tip, pick) {
  const entries = [];
  let name = null;
  for (const line of text.split("\n")) {
    if (!line || line[0] !== "{") continue;
    let e;
    try { e = JSON.parse(line); } catch { continue; }
    if (e.type === "session_info" && e.name) name = e.name;
    let message = null;
    const m = e.type === "message" ? e.message : null;
    if (m && typeof m.role === "string" && Array.isArray(m.content)) {
      message = {
        role: m.role,
        text: m.content.filter((b) => b && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("\n"),
      };
    }
    const ts = typeof e.timestamp === "string" ? e.timestamp
      : typeof e.timestamp === "number" ? new Date(e.timestamp).toISOString() : null;
    entries.push({ id: typeof e.id === "string" ? e.id : null, parent: typeof e.parentId === "string" ? e.parentId : null, message, ts });
  }

  const byId = new Map();
  for (const e of entries) if (e.id) byId.set(e.id, e);
  const chainFrom = (start) => {
    const branch = new Set();
    for (let cur = start; cur; ) {
      if (branch.has(cur.id)) return new Set();
      branch.add(cur.id);
      if (!cur.parent) break;
      cur = byId.get(cur.parent);
      if (!cur) return new Set();
    }
    return branch;
  };
  const repliesOn = (branch) => {
    const out = [];
    for (let i = entries.length - 1; i >= 0 && out.length < pick; i--) {
      const e = entries[i];
      if (e.id && branch.has(e.id) && e.message && e.message.role === "assistant" && e.message.text.trim()) {
        out.push({ id: e.id, text: e.message.text, ts: e.ts });
      }
    }
    return out;
  };

  const newest = [...entries].reverse().find((e) => e.id);
  const atLeaf = newest && tip !== undefined && newest.id === tip;
  const replies = repliesOn(chainFrom(atLeaf ? (leaf ? byId.get(leaf) : null) : newest));
  // Herdr Annotate names this case: pi stands before the first reply of its
  // branch (moved there with /tree), while the newest branch has replies.
  const beforeFirst = !replies.length && atLeaf && repliesOn(chainFrom(newest)).length > 0;
  return { name, replies, beforeFirst };
}
