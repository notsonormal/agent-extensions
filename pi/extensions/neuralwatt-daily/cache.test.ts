// Tests of the shared quota cache and its file lock. Run with:
// node --test pi/extensions/neuralwatt-daily/cache.test.ts

import assert from "node:assert/strict";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import test from "node:test";

import { QuotaCache, type QuotaCacheOptions } from "./cache.ts";
import type { QuotaSnapshot } from "./quota.ts";

function snapshot(remaining: number): QuotaSnapshot {
	return {
		snapshot_at: "2026-12-18T11:59:45Z",
		daily_free_energy: {
			kwh_included: 0.1,
			kwh_used: 0.1 - remaining,
			kwh_remaining: remaining,
			reset_at: "2026-12-19T00:00:00Z",
			model_labels: ["DeepSeek-V4.1-Flash"],
		},
	};
}

function setup(options: Partial<QuotaCacheOptions> = {}) {
	const dir = mkdtempSync(path.join(tmpdir(), "nw-daily-cache-"));
	const file = path.join(dir, "quota.json");
	let clock = Date.parse("2026-12-18T12:00:00Z");
	const make = (extra: Partial<QuotaCacheOptions> = {}) =>
		new QuotaCache({
			file,
			now: () => clock,
			pollMs: 5,
			waitMs: 200,
			staleLockMs: 1_000,
			...options,
			...extra,
		});
	return {
		dir,
		file,
		lockFile: `${file}.lock`,
		make,
		now: () => clock,
		advance: (ms: number) => {
			clock += ms;
		},
		cleanup: () => rmSync(dir, { recursive: true, force: true }),
	};
}

test("a fetched quota is cached, reused within the TTL, and fetched again after it", async () => {
	const env = setup();
	try {
		const cache = env.make();
		let calls = 0;
		const fetch = async () => {
			calls++;
			return snapshot(calls === 1 ? 0.09 : 0.08);
		};

		const first = await cache.get({ fetch });
		assert.deepEqual(first, snapshot(0.09));
		assert.equal(calls, 1);
		const saved = JSON.parse(readFileSync(env.file, "utf8"));
		assert.equal(saved.fetchedAt, env.now());
		assert.deepEqual(saved.quota, snapshot(0.09));

		env.advance(15_000);
		const cached = await cache.get({ fetch });
		assert.deepEqual(cached, snapshot(0.09));
		assert.equal(calls, 1);

		env.advance(1);
		const fresh = await cache.get({ fetch });
		assert.deepEqual(fresh, snapshot(0.08));
		assert.equal(calls, 2);
	} finally {
		env.cleanup();
	}
});

test("a failed fetch is cached and never uses expired quota", async () => {
	const env = setup();
	try {
		const cache = env.make();
		let calls = 0;
		const fetch = async () => {
			calls++;
			if (calls === 1) return snapshot(0.09);
			if (calls === 2) return null;
			return snapshot(0.06);
		};

		assert.deepEqual(await cache.get({ fetch }), snapshot(0.09));
		env.advance(16_000);
		assert.equal(await cache.get({ fetch }), null);
		assert.equal(calls, 2);
		assert.equal(existsSync(env.lockFile), false);
		assert.equal(JSON.parse(readFileSync(env.file, "utf8")).quota, null);

		assert.equal(await cache.get({ fetch }), null);
		assert.equal(calls, 2);

		env.advance(15_001);
		assert.deepEqual(await cache.get({ fetch }), snapshot(0.06));
		assert.equal(calls, 3);
	} finally {
		env.cleanup();
	}
});

test("malformed cache files and expired entries are ignored", async () => {
	const env = setup();
	try {
		writeFileSync(env.file, "{not json");
		const cache = env.make();
		let calls = 0;
		const fetch = async () => {
			calls++;
			return snapshot(0.08);
		};
		assert.deepEqual(await cache.get({ fetch }), snapshot(0.08));
		assert.equal(calls, 1);

		writeFileSync(
			env.file,
			JSON.stringify({ fetchedAt: env.now(), quota: { daily_free_energy: { kwh_remaining: "bad" } } }),
		);
		env.advance(20_000);
		assert.deepEqual(await cache.get({ fetch }), snapshot(0.08));
		assert.equal(calls, 2);
	} finally {
		env.cleanup();
	}
});

test("concurrent processes share one fetch through the lock and the cache", async () => {
	const env = setup();
	try {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let calls = 0;
		const fetch = async () => {
			calls++;
			await gate;
			return snapshot(0.095);
		};

		const first = env.make().get({ fetch });
		const second = env.make().get({ fetch });
		release();
		const results = await Promise.all([first, second]);

		assert.deepEqual(results, [snapshot(0.095), snapshot(0.095)]);
		assert.equal(calls, 1);
		assert.equal(existsSync(env.lockFile), false);
	} finally {
		env.cleanup();
	}
});

test("concurrent processes share one failed fetch", async () => {
	const env = setup();
	try {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		let calls = 0;
		const fetch = async () => {
			calls++;
			await gate;
			return null;
		};

		const first = env.make().get({ fetch });
		const second = env.make().get({ fetch });
		release();
		const results = await Promise.all([first, second]);

		assert.deepEqual(results, [null, null]);
		assert.equal(calls, 1);
		assert.equal(existsSync(env.lockFile), false);
	} finally {
		env.cleanup();
	}
});

test("a stale lock is removed and the fetch proceeds", async () => {
	const env = setup();
	try {
		writeFileSync(env.lockFile, `${env.now() - 2_000}:999:stale`);
		const cache = env.make();
		let calls = 0;
		const result = await cache.get({
			fetch: async () => {
				calls++;
				return snapshot(0.09);
			},
		});

		assert.deepEqual(result, snapshot(0.09));
		assert.equal(calls, 1);
		assert.equal(existsSync(env.lockFile), false);
	} finally {
		env.cleanup();
	}
});

test("a live lock held by another process makes this call wait and then fall back", async () => {
	const env = setup({ waitMs: 30, pollMs: 5 });
	try {
		const lock = `${env.now()}:999:other`;
		writeFileSync(env.lockFile, lock);
		const cache = env.make({ waitMs: 30, pollMs: 5 });
		let calls = 0;
		const result = await cache.get({
			fetch: async () => {
				calls++;
				return snapshot(0.09);
			},
		});

		assert.equal(result, null);
		assert.equal(calls, 0);
		assert.equal(readFileSync(env.lockFile, "utf8"), lock);
	} finally {
		env.cleanup();
	}
});

test("an old lock file with an unreadable token is treated as stale by mtime", async () => {
	const env = setup();
	try {
		writeFileSync(env.lockFile, "");
		const old = new Date(Date.now() - 60_000);
		utimesSync(env.lockFile, old, old);
		const cache = env.make();
		const result = await cache.get({ fetch: async () => snapshot(0.09) });

		assert.deepEqual(result, snapshot(0.09));
		assert.equal(existsSync(env.lockFile), false);
	} finally {
		env.cleanup();
	}
});

test("an already aborted request does not fetch", async () => {
	const env = setup();
	try {
		const controller = new AbortController();
		controller.abort();
		let calls = 0;
		const result = await env.make().get({
			signal: controller.signal,
			fetch: async () => {
				calls++;
				return snapshot(0.09);
			},
		});

		assert.equal(result, null);
		assert.equal(calls, 0);
		assert.equal(existsSync(env.lockFile), false);
	} finally {
		env.cleanup();
	}
});
