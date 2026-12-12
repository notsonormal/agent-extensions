// The run limit of sub-agents: at most MAX_RUNNING_JOBS per provider run at
// once, counted over every pi process on the machine. The places are those of
// pi-herdr-delegate: each sub-agent writes a job folder under the same root and
// claims a place under the same lock, so delegates and sub-agents share them.
//
// A folder lives only while its sub-agent waits or runs. Its job.json says
// inProcess, so a place of a pi process that died is free at once, and the
// next RunLimit in any process removes the folder.

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  claimPlace,
  parentAlive,
  pidAlive,
  processStartTime,
  providerOf,
  type QueueJob,
  readJobFolders,
  writeJson,
} from "../pi-herdr-delegate/lib.ts";

// Places of other processes free up without a signal, so a waiting sub-agent asks again this often.
const POLL_MS = 2000;

/** One sub-agent's place in the run limit of its provider. */
export interface Place {
  /** Its place in the queue of its provider, counted from 1; undefined once it may run. */
  readonly queued?: number;
  /** When it joined the queue. A sub-agent that gave its place up claims again with this, so it is first in line. */
  readonly queuedAt: number;
  /** Resolves when the sub-agent may run; rejects when the place is cancelled first. */
  readonly ready: Promise<void>;
  onQueuedChange?: () => void;
  /** Does nothing once the place is ready: a running sub-agent frees it with release() when it ends. */
  cancel(): void;
  release(): void;
}

export interface RunLimitOptions {
  pollMs?: number;
  alive?: (pid: number | undefined) => boolean;
}

class FolderPlace implements Place {
  queued?: number;
  readonly ready: Promise<void>;
  onQueuedChange?: () => void;
  readonly job: QueueJob;
  private readonly free: (place: FolderPlace) => void;
  private resolveReady!: () => void;
  private rejectReady!: (error: Error) => void;

  constructor(job: QueueJob, free: (place: FolderPlace) => void) {
    this.job = job;
    this.free = free;
    this.ready = new Promise<void>((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    // A cancel before anyone awaits must not be an unhandled rejection.
    this.ready.catch(() => {});
  }

  get queuedAt(): number {
    return this.job.queuedAt;
  }

  get freed(): boolean {
    return this.job.settled === true;
  }

  moveTo(queued: number): void {
    if (this.queued === queued) return;
    this.queued = queued;
    this.onQueuedChange?.();
  }

  start(): void {
    this.job.status = "running";
    writeJson(path.join(this.job.dir, "job.json"), this.job);
    this.queued = undefined;
    this.onQueuedChange?.();
    this.resolveReady();
  }

  cancel(): void {
    if (this.freed || this.queued === undefined) return;
    this.free(this);
    this.rejectReady(new Error("stopped while it waited for a place"));
  }

  release(): void {
    if (!this.freed) this.free(this);
  }
}

export class RunLimit {
  private readonly waiting: FolderPlace[] = [];
  private timer?: ReturnType<typeof setInterval>;
  private draining: Promise<void> = Promise.resolve();
  private readonly root: string;
  private readonly pollMs: number;
  private readonly alive: (pid: number | undefined) => boolean;

  constructor(root: string, options: RunLimitOptions = {}) {
    this.root = root;
    this.pollMs = options.pollMs ?? POLL_MS;
    this.alive = options.alive ?? pidAlive;
    this.removeFoldersOfEndedProcesses();
  }

  /**
   * Claims a place for a sub-agent of `model` (provider/id). A full provider queues it,
   * oldest first. `queuedAt` gives an earlier time, for a sub-agent that gave its place
   * up while it waited for its own sub-agents.
   */
  async enter(role: string, model: string, queuedAt = Date.now()): Promise<Place> {
    const id = `inline-${randomUUID().slice(0, 8)}`;
    const dir = path.join(this.root, id);
    fs.mkdirSync(dir, { recursive: true });
    const job: QueueJob = {
      id,
      dir,
      status: "queued",
      queuedAt,
      role: { name: role, model },
      provider: providerOf(model),
      parentPid: process.pid,
      parentStartTime: processStartTime(process.pid),
      inProcess: true,
    };
    const place = new FolderPlace(job, (p) => this.free(p));
    let decision;
    try {
      decision = await this.claim(place);
    } catch (error) {
      place.release();
      throw error;
    }
    if (decision.starts) {
      place.start();
    } else {
      place.moveTo(decision.place);
      this.waiting.push(place);
      this.timer ??= setInterval(() => void this.drain(), this.pollMs);
      this.timer.unref?.();
    }
    return place;
  }

  /** Asks again for each waiting place, oldest first. One pass at a time. */
  drain(): Promise<void> {
    this.draining = this.draining.then(() => this.drainOnce()).catch(() => {});
    return this.draining;
  }

  private async drainOnce(): Promise<void> {
    for (const place of [...this.waiting]) {
      if (place.freed) continue;
      const decision = await this.claim(place);
      if (place.freed) continue;
      if (decision.starts) {
        this.leaveQueue(place);
        place.start();
      } else {
        place.moveTo(decision.place);
      }
    }
    this.stopTimerIfIdle();
  }

  private claim(place: FolderPlace) {
    return claimPlace(this.root, place.job, { alive: this.alive });
  }

  private leaveQueue(place: FolderPlace): void {
    const at = this.waiting.indexOf(place);
    if (at >= 0) this.waiting.splice(at, 1);
  }

  private free(place: FolderPlace): void {
    place.job.settled = true;
    this.leaveQueue(place);
    fs.rmSync(place.job.dir, { recursive: true, force: true });
    this.stopTimerIfIdle();
    // The freed place may let a waiting sub-agent of this process run.
    if (this.waiting.length) void this.drain();
  }

  private stopTimerIfIdle(): void {
    if (this.waiting.length || !this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  private removeFoldersOfEndedProcesses(): void {
    for (const entry of readJobFolders(this.root)) {
      if (entry.job.inProcess && !parentAlive(entry.job, this.alive)) fs.rmSync(entry.dir, { recursive: true, force: true });
    }
  }
}
