// Tests of edit-diff formatting and clipping. Run with:
// node --test pi/extensions/edit-diff/format.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import { clipDiff, CUT_NOTE, DIFF_CHAR_LIMIT, editResultText } from "./format.ts";

const DIFF = "  1 | - old line\n  1 | + new line";

test("a diff gives the edit summary followed by the diff, singular and plural", () => {
	assert.equal(
		editResultText("src/a.ts", 1, DIFF),
		`Edited src/a.ts (1 replacement). Changed lines (- old, + new):\n${DIFF}`,
	);
	assert.equal(
		editResultText("src/a.ts", 2, DIFF),
		`Edited src/a.ts (2 replacements). Changed lines (- old, + new):\n${DIFF}`,
	);
});

test("a diff over the limit is cut at the limit with a note; exactly the limit is not cut", () => {
	const exact = "x".repeat(DIFF_CHAR_LIMIT);
	assert.equal(clipDiff(exact), exact);
	const longer = "y".repeat(DIFF_CHAR_LIMIT + 1);
	assert.equal(clipDiff(longer), `${"y".repeat(DIFF_CHAR_LIMIT)}${CUT_NOTE}`);
	assert.equal(CUT_NOTE, "\n[... diff cut; read the file to see the rest]");
});
