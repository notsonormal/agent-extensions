// Unit tests for the wait decision and the wait path. Run with:
// node --test pi/extensions/rate-limit-wait/index.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import { chooseWaitPath, decide, type WaitPathInput } from "./index.ts";

const NOW = 1_000_000;

test("decide stops when the 7-day limit is reached", () => {
	assert.deepEqual(decide({ capturedAt: NOW, sevenStatus: "rejected" }, NOW), {
		action: "stop",
		reason: "7-day limit reached (resets unknown); not waiting",
	});
	assert.equal(decide({ capturedAt: NOW, sevenUtil: 1 }, NOW).action, "stop");
});

test("decide retries in 5 minutes when the 5h reset time is unknown", () => {
	assert.deepEqual(decide({ capturedAt: NOW }, NOW), {
		action: "wait",
		untilS: NOW + 300,
		reason: "5h reset time unknown; retry in 5 min",
	});
});

test("decide retries in 1 minute when the 5h reset time has passed", () => {
	assert.deepEqual(decide({ capturedAt: NOW, fiveReset: NOW - 1, fiveUtil: 0.95 }, NOW), {
		action: "wait",
		untilS: NOW + 60,
		reason: "5h reset time has passed; retry in 1 min",
	});
});

test("decide stops when the 5h window is not near full", () => {
	assert.deepEqual(decide({ capturedAt: NOW, fiveReset: NOW + 600, fiveUtil: 0.5 }, NOW), {
		action: "stop",
		reason: "5h window only 50% used; this is not the 5h limit",
	});
});

test("decide waits for the 5h reset when the 5h limit is reached", () => {
	assert.deepEqual(decide({ capturedAt: NOW, fiveReset: NOW + 1000, fiveUtil: 0.95 }, NOW), {
		action: "wait",
		untilS: NOW + 1060,
		reason: "5h limit reached",
	});
	const capped = decide({ capturedAt: NOW, fiveReset: NOW + 100000, fiveStatus: "rejected" }, NOW);
	if (capped.action !== "wait") throw new Error(`expected a wait decision, got: ${capped.reason}`);
	assert.equal(capped.untilS, NOW + 5 * 3600 + 15 * 60);
});

const LIMITS = { compactMinWaitS: 3600, compactMinTokens: 80_000 };
const LONG_LARGE_MAIN: WaitPathInput = {
	waitS: 4 * 3600,
	contextTokens: 150_000,
	mode: "tui",
	isInlineSubagent: false,
	isDelegateJob: false,
};

test("chooseWaitPath compacts a main session or an inline sub-agent before a long wait with a large context", () => {
	assert.equal(chooseWaitPath(LONG_LARGE_MAIN, LIMITS), "compact");
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, mode: "print", isInlineSubagent: true }, LIMITS), "compact");
});

test("chooseWaitPath holds a wait of up to an hour", () => {
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, waitS: 3600 }, LIMITS), "hold");
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, waitS: 3601 }, LIMITS), "compact");
});

test("chooseWaitPath holds a context of up to the threshold, or of unknown size", () => {
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, contextTokens: 80_000 }, LIMITS), "hold");
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, contextTokens: 80_001 }, LIMITS), "compact");
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, contextTokens: null }, LIMITS), "hold");
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, contextTokens: undefined }, LIMITS), "hold");
});

test("chooseWaitPath holds a session that ends when its run settles", () => {
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, mode: "print" }, LIMITS), "hold");
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, mode: "json" }, LIMITS), "hold");
	assert.equal(chooseWaitPath({ ...LONG_LARGE_MAIN, isDelegateJob: true }, LIMITS), "hold");
});
