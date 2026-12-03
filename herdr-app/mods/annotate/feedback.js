// Note rules, and the message pi gets. The message copies Herdr Annotate's
// (plannotator-tui, crates/plannotator-tui/src/export.rs and app/replies.rs).
// No Herdr imports, so Node can test this file.

import { splitBlocks, sourceSpan } from "./blocks.js";

export const KINDS = {
  approve: { icon: "👍", label: "Looks good" },
  comment: { icon: "💬", label: "Comment" },
  remove: { icon: "✗", label: "Remove this" },
};

// 👍 and ✗ are verdicts: one block or one selection holds at most one verdict.
// 💬 comments are not verdicts, so a target can hold any number of them.
// (A user decision; Herdr Annotate lets one range hold both.)
const VERDICTS = new Set(["approve", "remove"]);

/** Same block, and the same selected range (or both the whole block). */
export function sameTarget(a, b) {
  return a.block === b.block && sameRange(a.range, b.range);
}

/** The 👍 or ✗ note on this block or selection, if there is one. */
export function verdictOn(notes, target) {
  return notes.find((n) => VERDICTS.has(n.kind) && sameTarget(n, target));
}

/** `notes` plus `note`. A new verdict replaces the old verdict on the same target. */
export function addNote(notes, note) {
  const old = VERDICTS.has(note.kind) ? verdictOn(notes, note) : null;
  return [...notes.filter((n) => n !== old), note];
}

function sameRange(a, b) {
  return (!a && !b) || (!!a && !!b && a.start === b.start && a.end === b.end);
}

/** Not sent yet, or changed since it was sent (Herdr Annotate's is_pending). */
export function pending(note) {
  return !note.sent || (note.updated ?? note.id) > note.sent;
}

/** Notes with where they sit in the reply, in reply order. */
export function placed(notes, reply, blocks) {
  return notes
    .filter((n) => blocks[n.block])
    .map((note) => ({ note, ...sourceSpan(reply, blocks[note.block], note.range) }))
    .sort((a, b) => a.start - b.start || a.note.id - b.note.id);
}

/**
 * Which replies a send covers, as Herdr Annotate's reply_feedback: every reply
 * with notes, except one that is not open and whose notes were all sent. The
 * newest reply alone is named "pi · last message". Any other send names each
 * reply by its place in the picker, so pi can tell which reply the line numbers
 * belong to. Herdr Annotate calls a lone older reply "last message" too.
 * @param {{ index, text, notes, open }[]} replies with their blocks' notes
 * @param {number} total how many replies the picker lists
 */
export function sendGroups(replies, total) {
  const chosen = replies.filter((r) => r.notes.length && (r.open || r.notes.some(pending)));
  return chosen
    .sort((a, b) => a.index - b.index)
    .map((r) => ({
      index: r.index,
      name:
        chosen.length === 1 && r.index === 0 ? "pi · last message" : replyName(r.index, total, r.text),
      entries: placed(r.notes, r.text, splitBlocks(r.text)),
    }));
}

/** `pi · message 2 of 3 ("first line")`, numbered as the picker lists them. */
export function replyName(index, total, text) {
  let first = text.split("\n").map((l) => l.trim().replace(/^#+/, "").trim()).find((l) => l) ?? "";
  if ([...first].length > 60) first = `${[...first].slice(0, 59).join("")}…`;
  return `pi · message ${index + 1} of ${total} ("${first}")`;
}

/** The message: one "# Annotations on <name>" section per group. */
export function formatFeedback(groups) {
  const parts = groups.filter((g) => g.entries.length).map((g) => section(g.name, g.entries));
  return parts.length ? parts.join("\n") : "No annotations.";
}

function section(name, entries) {
  let out = `# Annotations on ${name}\n\n`;
  entries.forEach((e, i) => {
    const lines = e.first === e.last ? ` (line ${e.first})` : ` (lines ${e.first}\u2013${e.last})`;
    out += `## Annotation ${i + 1}${lines}\n`;
    const body = (e.note.comment ?? "").trim();
    if (e.note.kind === "remove") {
      out += `Remove this:\n${fenced(e.quote)}> ${body || "I don't want this."}\n`;
    } else if (e.note.kind === "approve") {
      out += `Looks good: "${singleLine(e.quote)}"\n`;
      if (body) out += `> ${body.replace(/\n/g, "\n> ")}\n`;
    } else {
      out += `Comment on: "${singleLine(e.quote)}"\n> ${body.replace(/\n/g, "\n> ")}\n`;
    }
    out += "\n";
  });
  return out;
}

/** A fence longer than any backtick run inside the text, so quoted Markdown cannot escape. */
function fenced(text) {
  const longest = Math.max(0, ...text.split(/[^`]/).map((s) => s.length));
  const fence = "`".repeat(Math.max(longest, 2) + 1);
  return `${fence}\n${text}\n${fence}\n`;
}

function singleLine(text) {
  return text.split(/\s+/).filter(Boolean).join(" ");
}
