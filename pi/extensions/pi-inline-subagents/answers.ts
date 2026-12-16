// The answers of a parent's background sub-agents, with no pi imports so plain
// `node --test` can load it.
//
// Each parent (the main session or a sub-agent) has one box. An answer waits in
// it, with the id of its sub-agent, until the parent can take it in, and it
// leaves the box only once: a delivery takes it, or a tool call that reports it
// some other way (subagent_send continuing that sub-agent) takes it by id.
//
// A sub-agent does not finish while answers are still to come. An answer counts
// only for the run that started its sub-agent: a run that fails stops its
// sub-agents, but their answers settle later, and a continue may already have
// started a new run. Such an answer must not keep the new run waiting, nor enter
// its conversation.

/** A background answer and the id of the sub-agent that gave it. */
export interface Answer {
  readonly id: string;
  readonly text: string;
}

export class BackgroundAnswers {
  /** Ids of the answers of the current run still to come, one entry per answer. */
  private coming: string[] = [];
  private arrived: Answer[] = [];
  /** Counts resets, so an answer of an earlier run is dropped. */
  private run = 0;
  private wakers: (() => void)[] = [];
  private readonly onArrive?: () => void;

  /** `onArrive` runs after each answer with text enters the box. */
  constructor(onArrive?: () => void) {
    this.onArrive = onArrive;
  }

  /** True while an answer of the current run is still to come. */
  get pending(): boolean {
    return this.coming.length > 0;
  }

  /** True when an answer waits in the box. */
  get held(): boolean {
    return this.arrived.length > 0;
  }

  /** The ids whose answers are still to come, each once, in the order they were expected. */
  get comingIds(): string[] {
    return [...new Set(this.coming)];
  }

  /** Counts `answer` of sub-agent `id` for the current run. undefined means nothing to tell. */
  expect(id: string, answer: Promise<string | undefined>): void {
    const run = this.run;
    this.coming.push(id);
    const settle = (text: string | undefined) => {
      if (run !== this.run) return;
      this.coming.splice(this.coming.indexOf(id), 1);
      if (text) this.arrived.push({ id, text });
      this.wake();
      if (text) this.onArrive?.();
    };
    void answer.then(settle, () => settle(undefined));
  }

  /** The answers that came, removed from the box. */
  take(): Answer[] {
    return this.arrived.splice(0);
  }

  /** The answers of sub-agent `id` that came, removed from the box; the others stay. */
  takeFor(id: string): Answer[] {
    const mine = this.arrived.filter((a) => a.id === id);
    this.arrived = this.arrived.filter((a) => a.id !== id);
    return mine;
  }

  /** Resolves when an answer comes, when none is to come, or on reset(). */
  next(): Promise<void> {
    if (this.arrived.length || !this.coming.length) return Promise.resolve();
    return new Promise((resolve) => this.wakers.push(resolve));
  }

  /**
   * Resolves when no answer of the sub-agents `ids` is still to come, after `ms`,
   * on abort, or on reset(). The answers stay in the box for the caller to take.
   */
  async waitFor(ids: readonly string[], ms: number, signal?: AbortSignal): Promise<void> {
    const open = () => ids.some((id) => this.coming.includes(id));
    if (!open() || signal?.aborted) return;
    let end!: () => void;
    const stop = new Promise<void>((resolve) => (end = resolve));
    const timer = setTimeout(end, ms);
    signal?.addEventListener("abort", end, { once: true });
    let stopped = false;
    void stop.then(() => (stopped = true));
    try {
      while (open() && !stopped) await Promise.race([new Promise<void>((resolve) => this.wakers.push(resolve)), stop]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", end);
    }
  }

  /** The ids of the answers that came and are still in the box, each once. */
  get heldIds(): string[] {
    return [...new Set(this.arrived.map((a) => a.id))];
  }

  /** A run starts, ends or is stopped: answers expected before do not count and are not delivered. */
  reset(): void {
    this.run++;
    this.coming = [];
    this.arrived = [];
    this.wake();
  }

  private wake(): void {
    for (const resolve of this.wakers.splice(0)) resolve();
  }
}
