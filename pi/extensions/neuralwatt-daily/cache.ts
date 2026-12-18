// Quota snapshot shared by every Pi process on the machine. A request that
// cannot get a fresh snapshot falls back; old quota is never a reason to spend
// paid NeuralWatt credit.

import { randomUUID } from "node:crypto";
import {
	closeSync,
	linkSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import * as path from "node:path";

import { parseQuota, type QuotaSnapshot } from "./quota.ts";

const DEFAULT_TTL_MS = 15_000;
const DEFAULT_WAIT_MS = 2_500;
const DEFAULT_STALE_LOCK_MS = 5_000;
const DEFAULT_POLL_MS = 50;

export interface QuotaCacheEntry {
	fetchedAt: number;
	quota: QuotaSnapshot | null;
}

export type QuotaFetcher = (signal?: AbortSignal) => Promise<QuotaSnapshot | null>;

export interface QuotaCacheOptions {
	file: string;
	ttlMs?: number;
	waitMs?: number;
	staleLockMs?: number;
	pollMs?: number;
	now?: () => number;
	sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export interface QuotaCacheGetOptions {
	fetch: QuotaFetcher;
	signal?: AbortSignal;
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		if (signal?.aborted) {
			resolve();
			return;
		}
		const timer = setTimeout(done, ms);
		function done() {
			clearTimeout(timer);
			signal?.removeEventListener("abort", done);
			resolve();
		}
		signal?.addEventListener("abort", done, { once: true });
	});
}

export class QuotaCache {
	private readonly file: string;
	private readonly lockFile: string;
	private readonly ttlMs: number;
	private readonly waitMs: number;
	private readonly staleLockMs: number;
	private readonly pollMs: number;
	private readonly now: () => number;
	private readonly sleep: (ms: number, signal?: AbortSignal) => Promise<void>;

	constructor(options: QuotaCacheOptions) {
		this.file = options.file;
		this.lockFile = `${options.file}.lock`;
		this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
		this.waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
		this.staleLockMs = options.staleLockMs ?? DEFAULT_STALE_LOCK_MS;
		this.pollMs = options.pollMs ?? DEFAULT_POLL_MS;
		this.now = options.now ?? Date.now;
		this.sleep = options.sleep ?? defaultSleep;
	}

	async get(options: QuotaCacheGetOptions): Promise<QuotaSnapshot | null> {
		const signal = options.signal;
		if (signal?.aborted) return null;

		// undefined means no usable cache entry; null is a fresh cached fetch failure.
		const usable = (): QuotaSnapshot | null | undefined => {
			const entry = this.readEntry();
			if (!entry) return undefined;
			const age = this.now() - entry.fetchedAt;
			if (age < 0 || age > this.ttlMs) return undefined;
			return entry.quota;
		};

		const cached = usable();
		if (cached !== undefined) return cached;

		const deadline = Date.now() + this.waitMs;
		for (;;) {
			if (signal?.aborted) return null;
			const token = this.tryAcquireLock();
			if (token) {
				try {
					const raced = usable();
					if (raced !== undefined) return raced;
					const quota = await options.fetch(signal);
					this.writeEntry({ fetchedAt: this.now(), quota });
					return quota;
				} finally {
					this.releaseLock(token);
				}
			}
			const raced = usable();
			if (raced !== undefined) return raced;
			if (Date.now() >= deadline) return null;
			await this.sleep(this.pollMs, signal);
		}
	}

	private readEntry(): QuotaCacheEntry | null {
		try {
			const raw = JSON.parse(readFileSync(this.file, "utf8")) as Record<string, unknown>;
			if (typeof raw.fetchedAt !== "number" || !Number.isFinite(raw.fetchedAt)) return null;
			if (raw.quota === null) return { fetchedAt: raw.fetchedAt, quota: null };
			const quota = parseQuota(raw.quota);
			if (!quota) return null;
			return { fetchedAt: raw.fetchedAt, quota };
		} catch {
			return null;
		}
	}

	private writeEntry(entry: QuotaCacheEntry): void {
		const tmp = `${this.file}.${process.pid}.${randomUUID()}.tmp`;
		try {
			mkdirSync(path.dirname(this.file), { recursive: true });
			writeFileSync(tmp, `${JSON.stringify(entry)}\n`);
			renameSync(tmp, this.file);
		} catch {
			// A cache write failure only means the next request fetches again.
			try {
				unlinkSync(tmp);
			} catch {
				// The temporary file was never created.
			}
		}
	}

	private tryAcquireLock(): string | null {
		let breaksLeft = 2;
		for (;;) {
			const token = `${this.now()}:${process.pid}:${randomUUID()}`;
			let fd: number;
			try {
				mkdirSync(path.dirname(this.lockFile), { recursive: true });
				fd = openSync(this.lockFile, "wx");
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== "EEXIST") return null;
				if (breaksLeft === 0 || !this.breakStaleLock()) return null;
				breaksLeft--;
				continue;
			}
			try {
				writeFileSync(fd, token);
				return token;
			} catch {
				try {
					unlinkSync(this.lockFile);
				} catch {
					// Nothing to clean up.
				}
				return null;
			} finally {
				closeSync(fd);
			}
		}
	}

	private readLockSnapshot(): { raw: string; stale: boolean } | null {
		let raw: string;
		try {
			raw = readFileSync(this.lockFile, "utf8");
		} catch {
			return null;
		}
		const stamp = Number(raw.split(":")[0]);
		if (raw.length > 0 && Number.isFinite(stamp)) {
			return { raw, stale: this.now() - stamp > this.staleLockMs };
		}
		try {
			return { raw, stale: Date.now() - statSync(this.lockFile).mtimeMs > this.staleLockMs };
		} catch {
			return null;
		}
	}

	private breakStaleLock(): boolean {
		const observed = this.readLockSnapshot();
		if (!observed?.stale) return false;
		const displaced = `${this.lockFile}.${process.pid}.${randomUUID()}.stale`;
		try {
			renameSync(this.lockFile, displaced);
		} catch {
			return false;
		}
		try {
			const raw = readFileSync(displaced, "utf8");
			if (raw === observed.raw) return true;
			// A fresh lock appeared between the look and the rename: put it back.
			try {
				linkSync(displaced, this.lockFile);
			} catch {
				// Another process created a lock while the fresh one was displaced.
			}
			return false;
		} catch {
			return false;
		} finally {
			try {
				unlinkSync(displaced);
			} catch {
				// Already cleaned up.
			}
		}
	}

	private releaseLock(token: string): void {
		try {
			if (readFileSync(this.lockFile, "utf8") === token) unlinkSync(this.lockFile);
		} catch {
			// Already gone or taken over by another process.
		}
	}
}
