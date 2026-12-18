// Tests of the NeuralWatt daily quota parsing and route decision. Run with:
// node --test pi/extensions/neuralwatt-daily/quota.test.ts

import assert from "node:assert/strict";
import test from "node:test";

import {
	decideRoute,
	isDeepSeekCovered,
	parseQuota,
	type QuotaSnapshot,
} from "./quota.ts";

const NOW_MS = Date.parse("2026-12-18T12:00:00Z");

function quotaResponse(overrides: Record<string, unknown> = {}): unknown {
	return {
		snapshot_at: "2026-12-18T11:59:45Z",
		account: { id: "acct" },
		daily_free_energy: {
			kwh_included: 0.1,
			kwh_used: 0,
			kwh_remaining: 0.1,
			reset_at: "2026-12-19T00:00:00Z",
			model_labels: ["DeepSeek-V4.1-Flash", "GLM-5.3-Flash"],
			...overrides,
		},
	};
}

function snapshot(
	remaining = 0.1,
	labels = ["DeepSeek-V4.1-Flash"],
	included = 0.1,
): QuotaSnapshot {
	return {
		daily_free_energy: {
			kwh_included: included,
			kwh_used: included - remaining,
			kwh_remaining: remaining,
			reset_at: "2026-12-19T00:00:00Z",
			model_labels: labels,
		},
	};
}

test("parseQuota reads the fields the router uses and ignores the rest", () => {
	assert.deepEqual(parseQuota(quotaResponse()), {
		snapshot_at: "2026-12-18T11:59:45Z",
		daily_free_energy: {
			kwh_included: 0.1,
			kwh_used: 0,
			kwh_remaining: 0.1,
			reset_at: "2026-12-19T00:00:00Z",
			model_labels: ["DeepSeek-V4.1-Flash", "GLM-5.3-Flash"],
		},
	});
});

test("parseQuota reports a missing or null grant as a null daily_free_energy", () => {
	assert.deepEqual(parseQuota({ snapshot_at: "x", daily_free_energy: null }), {
		snapshot_at: "x",
		daily_free_energy: null,
	});
	assert.deepEqual(parseQuota({ daily_free_energy: undefined }), {
		snapshot_at: undefined,
		daily_free_energy: null,
	});
});

test("parseQuota rejects malformed quota responses", () => {
	for (const value of [null, undefined, "quota", 42, [], { daily_free_energy: "yes" }]) {
		assert.equal(parseQuota(value), null);
	}
	assert.equal(parseQuota(quotaResponse({ kwh_remaining: "0.1" })), null);
	assert.equal(parseQuota(quotaResponse({ kwh_used: Infinity })), null);
	assert.equal(parseQuota(quotaResponse({ reset_at: 123 })), null);
	assert.equal(parseQuota(quotaResponse({ model_labels: "DeepSeek-V4.1-Flash" })), null);
	assert.equal(parseQuota(quotaResponse({ model_labels: ["DeepSeek-V4.1-Flash", 7] })), null);
});

test("isDeepSeekCovered matches the dashboard label spelling and punctuation", () => {
	assert.equal(isDeepSeekCovered(["DeepSeek-V4.1-Flash"]), true);
	assert.equal(isDeepSeekCovered(["DeepSeek V4.1 Flash"]), true);
	assert.equal(isDeepSeekCovered(["GLM-5.3-Flash", "deepseek v4.1 flash"]), true);
	assert.equal(isDeepSeekCovered(["DeepSeek-V4.1-Flash-Lite"]), false);
	assert.equal(isDeepSeekCovered(["GLM-5.3-Flash"]), false);
	assert.equal(isDeepSeekCovered([]), false);
});

test("decideRoute uses NeuralWatt while the grant has headroom and DeepSeek is covered", () => {
	assert.equal(decideRoute({ quota: snapshot(0.1), nowMs: NOW_MS }), "neuralwatt");
	assert.equal(decideRoute({ quota: snapshot(0.011), nowMs: NOW_MS }), "neuralwatt");
});

test("decideRoute keeps 10% of the grant as reserve", () => {
	assert.equal(decideRoute({ quota: snapshot(0.01), nowMs: NOW_MS }), "opencode-go");
	assert.equal(decideRoute({ quota: snapshot(0.009), nowMs: NOW_MS }), "opencode-go");
	assert.equal(decideRoute({ quota: snapshot(0), nowMs: NOW_MS }), "opencode-go");
	assert.equal(decideRoute({ quota: snapshot(Number.NaN), nowMs: NOW_MS }), "opencode-go");
});

test("decideRoute applies the reserve to a larger weekend grant", () => {
	assert.equal(
		decideRoute({ quota: snapshot(0.016, ["DeepSeek-V4.1-Flash"], 0.15), nowMs: NOW_MS }),
		"neuralwatt",
	);
	assert.equal(
		decideRoute({ quota: snapshot(0.015, ["DeepSeek-V4.1-Flash"], 0.15), nowMs: NOW_MS }),
		"opencode-go",
	);
	assert.equal(
		decideRoute({ quota: snapshot(0.011, ["DeepSeek-V4.1-Flash"], 0.15), nowMs: NOW_MS }),
		"opencode-go",
	);
});

test("decideRoute falls back when there is no grant or DeepSeek is not covered", () => {
	assert.equal(decideRoute({ quota: null, nowMs: NOW_MS }), "opencode-go");
	assert.equal(
		decideRoute({ quota: { daily_free_energy: null }, nowMs: NOW_MS }),
		"opencode-go",
	);
	assert.equal(
		decideRoute({ quota: snapshot(0.1, ["GLM-5.3-Flash"]), nowMs: NOW_MS }),
		"opencode-go",
	);
	assert.equal(decideRoute({ quota: snapshot(0.1, []), nowMs: NOW_MS }), "opencode-go");
	assert.equal(
		decideRoute({ quota: snapshot(0.1, ["DeepSeek-V4.1-Flash"], 0), nowMs: NOW_MS }),
		"opencode-go",
	);
});

test("decideRoute stops at the 2027-04-01T00:00:00Z promo deadline", () => {
	const cutoffMs = Date.parse("2027-04-01T00:00:00Z");
	assert.equal(decideRoute({ quota: snapshot(0.1), nowMs: cutoffMs - 1 }), "neuralwatt");
	assert.equal(decideRoute({ quota: snapshot(0.1), nowMs: cutoffMs }), "opencode-go");
	assert.equal(decideRoute({ quota: snapshot(0.1), nowMs: cutoffMs + 1 }), "opencode-go");
});
