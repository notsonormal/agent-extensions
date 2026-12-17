// Unit tests for the resume mark. Run with:
// node --test pi/extensions/rate-limit-wait/resume-slot.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import { markResumePending, pendingResume } from "./resume-slot.ts";

test("a resume mark is visible until released, and its promise resolves then", async () => {
	const release = markResumePending("s1");
	const resume = pendingResume("s1");
	assert.ok(resume);
	let resolved = false;
	void resume.then(() => (resolved = true));
	await Promise.resolve();
	assert.equal(resolved, false);
	release();
	await resume;
	assert.equal(pendingResume("s1"), undefined);
});

test("releasing an old mark leaves a newer mark of the same session", () => {
	const releaseOld = markResumePending("s2");
	const releaseNew = markResumePending("s2");
	const newer = pendingResume("s2");
	releaseOld();
	assert.equal(pendingResume("s2"), newer);
	releaseNew();
	releaseNew();
	assert.equal(pendingResume("s2"), undefined);
});
