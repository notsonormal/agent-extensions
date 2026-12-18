// Tests of the edit-diff tool_result handler. Run with:
// node --test pi/extensions/edit-diff/index.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import editDiff, { rewriteEditResult } from "./index.ts";

const DIFF = "  1 | - old line\n  1 | + new line";
const TEXT = `Edited src/a.ts (1 replacement). Changed lines (- old, + new):\n${DIFF}`;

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

test("an edit result replaces the first text block and keeps later blocks in order", () => {
	const image = { type: "image", data: "abc", mimeType: "image/png" };
	const second = { type: "text", text: "smoke-break note" };
	const result = rewriteEditResult(
		editEvent({ content: [{ type: "text", text: "old" }, image, second] }),
	);
	assert.deepEqual(result, {
		content: [{ type: "text", text: TEXT }, image, second],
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
	assert.deepEqual(result, { content: [{ type: "text", text: TEXT }] });
});

test("the registered tool_result handler returns the rewritten content", () => {
	let handler: ((event: any) => any) | undefined;
	editDiff({ on: (name: string, fn: (event: any) => any) => { if (name === "tool_result") handler = fn; } } as any);
	assert.ok(handler);
	assert.deepEqual(handler!(editEvent()), { content: [{ type: "text", text: TEXT }] });
	assert.equal(handler!(editEvent({ isError: true })), undefined);
});
