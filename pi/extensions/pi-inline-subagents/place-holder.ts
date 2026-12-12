// A sub-agent's place in the run limit over its runs, with no pi imports so plain
// `node --test` can load it.
//
// A run takes a place (begin). While the sub-agent waits on its own sub-agents it
// sends no requests, so it gives the place up and claims it back after the wait,
// with the time it first queued, so it is first in its provider's queue. That way
// the tree cannot deadlock on the limit.
//
// Waits can overlap: several foreground subagent calls in one message run in
// parallel, and the run loop waits for background answers. The place goes at the
// first wait and comes back after the last. Claims run one at a time: two claims
// in flight would both see no wait and both keep a place, and one would leak.

import { errorText } from "./format.ts";
import type { Place } from "./run-limit.ts";

/** The part of RunLimit a PlaceHolder uses. */
export interface PlaceSource {
  enter(role: string, model: string, queuedAt?: number): Promise<Place>;
}

export class PlaceHolder {
  private readonly source: PlaceSource;
  private readonly role: string;
  /** provider/id; undefined when pi picks the model inside the child, so the provider is unknown and no place is taken. */
  private readonly model?: string;
  /** Called with the place in the queue while the claim waits, and with undefined when a claim back got its place. */
  private readonly onQueued: (queued: number | undefined) => void;
  private place?: Place;
  private firstQueuedAt?: number;
  /** Waits now running; the place is given up while there is one. */
  private waits = 0;
  /** Set by stop() and end(): no claim of this run keeps a place any more. */
  private stopped = false;
  /** Counts runs, so a wait or a claim of an ended run does not touch the next one. */
  private run = 0;
  /** The claims, in order. Each starts when the one before it settled. */
  private claims: Promise<unknown> = Promise.resolve();

  constructor(source: PlaceSource, role: string, model: string | undefined, onQueued: (queued: number | undefined) => void) {
    this.source = source;
    this.role = role;
    this.model = model;
    this.onQueued = onQueued;
  }

  /** True while it holds a place, running or queued. */
  get holding(): boolean {
    return this.place !== undefined;
  }

  /**
   * Takes a place for a new run. Resolves with the place in the queue, or undefined
   * when the run may start. A run stopped while the claim was made holds no place.
   */
  begin(): Promise<number | undefined> {
    const run = ++this.run;
    this.stopped = false;
    this.waits = 0;
    this.firstQueuedAt = undefined;
    return this.serial(async () => {
      if (!this.model) return undefined;
      const place = await this.source.enter(this.role, this.model);
      if (run !== this.run || this.stopped) {
        drop(place);
        return undefined;
      }
      this.firstQueuedAt = place.queuedAt;
      this.hold(place);
      return place.queued;
    });
  }

  /** Resolves when the run may start; rejects when it was stopped while it queued. */
  ready(): Promise<void> {
    return this.place?.ready ?? Promise.resolve();
  }

  /**
   * Runs `wait` without a place, and claims a place back after the last wait. The
   * claim runs whether the wait succeeded or not: the caller goes on either way.
   * Throws the wait's error first, else the claim's.
   */
  async whileWaiting<T>(wait: () => Promise<T>): Promise<T> {
    const run = this.run;
    if (this.waits++ === 0) this.leave();
    let outcome: { value: T } | { error: unknown };
    try {
      outcome = { value: await wait() };
    } catch (error) {
      outcome = { error };
    }
    if (run === this.run && --this.waits === 0) {
      const claim = this.serial(() => this.claimBack(run));
      // A failed wait wins; its caller would not report the claim's error anyway.
      if ("error" in outcome) await claim.catch(() => {});
      else await claim;
    }
    if ("error" in outcome) throw outcome.error;
    return outcome.value;
  }

  /** The run was stopped: a queued place is given up at once; a running one stays until end(). */
  stop(): void {
    this.stopped = true;
    if (this.place?.queued === undefined) return;
    this.place.cancel();
    this.place = undefined;
  }

  /** The run ended: frees the place, and no claim of this run keeps one. */
  end(): void {
    this.stopped = true;
    this.leave();
  }

  private leave(): void {
    const place = this.place;
    this.place = undefined;
    if (place) drop(place);
  }

  private hold(place: Place): void {
    this.place = place;
    if (place.queued === undefined) return;
    this.onQueued(place.queued);
    place.onQueuedChange = () => {
      if (this.place === place && place.queued !== undefined) this.onQueued(place.queued);
    };
  }

  /** Claims a place again with the first queuedAt of the run, unless a new wait, a stop or a new run came first. */
  private async claimBack(run: number): Promise<void> {
    const model = this.model;
    if (!model || run !== this.run || this.stopped || this.waits > 0 || this.place) return;
    let place: Place;
    try {
      place = await this.source.enter(this.role, model, this.firstQueuedAt);
    } catch (err) {
      throw new Error(`could not claim a place in the run limit again: ${errorText(err)}`);
    }
    if (run !== this.run || this.stopped || this.waits > 0) {
      drop(place);
      return;
    }
    this.hold(place);
    try {
      await place.ready;
    } catch {
      // A new wait or a stop cancelled the claim; that is not an error of the wait.
      return;
    }
    if (this.place === place) this.onQueued(undefined);
  }

  private serial<T>(step: () => Promise<T>): Promise<T> {
    const next = this.claims.then(step);
    this.claims = next.catch(() => {});
    return next;
  }
}

function drop(place: Place): void {
  place.cancel();
  place.release();
}
