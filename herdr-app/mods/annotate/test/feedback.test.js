// node --test herdr-app/mods/annotate/test/feedback.test.js
import assert from "node:assert/strict";
import test from "node:test";

import { addNote, formatFeedback, pending, replyName, sameTarget, sendGroups, verdictOn } from "../feedback.js";

const note = (id, kind, block, extra = {}) => ({ id, kind, block, range: null, comment: "", ...extra });

// ── verdict rules ────────────────────────────────────────────────────────────

test("a new verdict replaces the other verdict on the same block", () => {
  let notes = addNote([], note(1, "approve", 0));
  notes = addNote(notes, note(2, "remove", 0));
  assert.deepEqual(notes.map((n) => n.id), [2]);
  assert.equal(verdictOn(notes, { block: 0, range: null })?.kind, "remove");
});

test("comments add up and do not replace a verdict", () => {
  let notes = addNote([], note(1, "approve", 0));
  notes = addNote(notes, note(2, "comment", 0));
  notes = addNote(notes, note(3, "comment", 0));
  assert.deepEqual(notes.map((n) => n.id), [1, 2, 3]);
});

test("a block and a selection inside it are separate targets", () => {
  const sel = { start: 2, end: 5 };
  assert.equal(sameTarget({ block: 0, range: null }, { block: 0, range: sel }), false);
  assert.equal(sameTarget({ block: 0, range: sel }, { block: 0, range: { ...sel } }), true);
  const notes = addNote(addNote([], note(1, "approve", 0)), note(2, "remove", 0, { range: sel }));
  assert.deepEqual(notes.map((n) => n.id), [1, 2]);
});

test("a note is pending until sent, and again after a change", () => {
  assert.equal(pending({ id: 5 }), true);
  assert.equal(pending({ id: 5, sent: 6 }), false);
  assert.equal(pending({ id: 5, sent: 6, updated: 7 }), true);
});

// ── the message ──────────────────────────────────────────────────────────────

const reply = ["Intro line.", "", "- login page", "", "Drop the `legacy` path."].join("\n");

test("the message uses Herdr Annotate's format, in reply order", () => {
  const groups = sendGroups(
    [{
      index: 0,
      text: reply,
      open: true,
      notes: [
        note(2, "remove", 2),
        note(1, "comment", 1, { comment: "Which page?\nBe specific." }),
        note(3, "approve", 0, { comment: "ok" }),
      ],
    }],
    1,
  );
  assert.equal(
    formatFeedback(groups),
    [
      "# Annotations on pi · last message",
      "",
      "## Annotation 1 (line 1)",
      'Looks good: "Intro line."',
      "> ok",
      "",
      "## Annotation 2 (line 3)",
      'Comment on: "- login page"',
      "> Which page?",
      "> Be specific.",
      "",
      "## Annotation 3 (line 5)",
      "Remove this:",
      "```",
      "Drop the `legacy` path.",
      "```",
      "> I don't want this.",
      "",
      "",
    ].join("\n"),
  );
});

test("a removed quote with a backtick run gets a longer fence", () => {
  const text = "Use ```js fences.";
  const out = formatFeedback(sendGroups([{ index: 0, text, open: true, notes: [note(1, "remove", 0)] }], 1));
  assert.match(out, /\n````\nUse ```js fences\.\n````\n/);
});

test("two replies with notes get one named section each, oldest first in picker order", () => {
  const groups = sendGroups(
    [
      { index: 2, text: "# Old plan\nbody", open: false, notes: [note(1, "comment", 1, { comment: "x" })] },
      { index: 0, text: "Newest reply", open: true, notes: [note(2, "approve", 0)] },
    ],
    3,
  );
  assert.deepEqual(groups.map((g) => g.name), ['pi · message 1 of 3 ("Newest reply")', 'pi · message 3 of 3 ("Old plan")']);
});

test("a reply that is not open and whose notes were all sent is left out", () => {
  const groups = sendGroups(
    [
      { index: 1, text: "old", open: false, notes: [note(1, "approve", 0, { sent: 9 })] },
      { index: 0, text: "new", open: true, notes: [note(2, "approve", 0, { sent: 9 })] },
    ],
    2,
  );
  assert.deepEqual(groups.map((g) => g.index), [0]);
  assert.equal(groups[0].name, "pi · last message");
});

test("a lone older reply is named by its place, not as the last message", () => {
  const groups = sendGroups(
    [
      { index: 6, text: "**Restart pi.** Exit pi.", open: true, notes: [note(1, "approve", 0)] },
      { index: 0, text: "new", open: false, notes: [] },
    ],
    25,
  );
  assert.deepEqual(groups.map((g) => g.name), ['pi · message 7 of 25 ("**Restart pi.** Exit pi.")']);
});

test("no notes gives the no-annotations text", () => {
  assert.equal(formatFeedback([]), "No annotations.");
});

test("a long first line is cut to 60 characters in the reply name", () => {
  const name = replyName(0, 2, "x".repeat(80));
  assert.equal(name, `pi · message 1 of 2 ("${"x".repeat(59)}…")`);
});
