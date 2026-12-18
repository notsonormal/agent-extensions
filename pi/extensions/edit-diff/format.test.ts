// Tests of edit-diff: formatting, clipping, and the tool_result handler. Run with:
// node --test pi/extensions/edit-diff/format.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import { clipDiff, CUT_NOTE, DIFF_CHAR_LIMIT, editResultText } from "./format.ts";
import editDiff, { rewriteEditResult } from "./index.ts";

const DIFF = "  1 | - old line\n  1 | + new line";

function editEvent(overrides: Record<string, unknown> = {}) {
	return {
		type: "tool_result",
		toolName: "edit",
		toolCallId: "c1",
		input: { path: "src/a.ts", edits: [{ oldText: "old", newText: "new" }] },
		content: [{ type: "text", text: "Successfully replaced 1 block(s) in src/a.ts." }],
		details: { diff: DIFF, patch: "..." },
		isError: false,
		...overrides,
	} as any;
}

test("a diff replaces the summary text with the edit summary and diff", () => {
	assert.equal(
		editResultText("src/a.ts", 1, DIFF),
		`Edited src/a.ts (1 replacement). Changed lines (- old, + new):\n${DIFF}`,
	);
	assert.equal(
		editResultText("src/a.ts", 2, DIFF),
		`Edited src/a.ts (2 replacements). Changed lines (- old, + new):\n${DIFF}`,
	);
});

test("an edit result keeps extra content blocks after the first text block in order", () => {
	const image = { type: "image", data: "abc", mimeType: "image/png" };
	const second = { type: "text", text: "smoke-break note" };
	const result = rewriteEditResult(
		editEvent({ content: [{ type: "text", text: "old" }, image, second] }),
	);
	assert.deepEqual(result, {
		content: [
			{ type: "text", text: `Edited src/a.ts (1 replacement). Changed lines (- old, + new):\n${DIFF}` },
			image,
			second,
		],
	});
});

test("a failed edit, an empty or missing diff, and other tools leave the result unchanged", () => {
	assert.equal(rewriteEditResult(editEvent({ isError: true })), undefined);
	assert.equal(rewriteEditResult(editEvent({ details: { diff: "" } })), undefined);
	assert.equal(rewriteEditResult(editEvent({ details: {} })), undefined);
	assert.equal(rewriteEditResult(editEvent({ details: undefined })), undefined);
	assert.equal(rewriteEditResult(editEvent({ toolName: "write", details: undefined })), undefined);
});

test("the edit count falls back to 1 when edits is missing", () => {
	const result = rewriteEditResult(editEvent({ input: { path: "src/a.ts" } }));
	assert.equal(
		result?.content?.[0]?.type === "text" && result.content[0].text,
		`Edited src/a.ts (1 replacement). Changed lines (- old, + new):\n${DIFF}`,
	);
});

test("a diff over 3,000 characters is cut at 3,000 with a note; exactly 3,000 is not cut", () => {
	const exact = "x".repeat(DIFF_CHAR_LIMIT);
	assert.equal(clipDiff(exact), exact);
	const longer = "y".repeat(DIFF_CHAR_LIMIT + 1);
	assert.equal(clipDiff(longer), `${"y".repeat(DIFF_CHAR_LIMIT)}${CUT_NOTE}`);
	assert.equal(CUT_NOTE, "\n[... diff cut; read the file to see the rest]");
});

test("the registered tool_result handler returns the rewritten content", () => {
	let handler: ((event: any) => any) | undefined;
	editDiff({ on: (name: string, fn: (event: any) => any) => { if (name === "tool_result") handler = fn; } } as any);
	assert.ok(handler);
	assert.deepEqual(handler!(editEvent()), {
		content: [
			{ type: "text", text: `Edited src/a.ts (1 replacement). Changed lines (- old, + new):\n${DIFF}` },
		],
	});
	assert.equal(handler!(editEvent({ isError: true })), undefined);
});
