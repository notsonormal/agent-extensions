// The answers of a sub-agent's background sub-agents, with no pi imports so plain
// `node --test` can load it.
//
// The sub-agent does not finish while answers are still to come. An answer counts
// only for the run that started its sub-agent: a run that fails stops its
// sub-agents, but their answers settle later, and a continue may already have
// started a new run. Such an answer must not keep the new run waiting, nor enter
// its conversation.

export class BackgroundAnswers {
  /** Answers of the current run still to come. */
  private coming = 0;
  private readonly arrived: string[] = [];
  /** Counts resets, so an answer of an earlier run is dropped. */
  private run = 0;
  private wakers: (() => void)[] = [];

  /** True while an answer of the current run is still to come. */
  get pending(): boolean {
    return this.coming > 0;
  }

  /** Counts `answer` for the current run. undefined means nothing to tell. */
  expect(answer: Promise<string | undefined>): void {
    const run = this.run;
    this.coming++;
    const settle = (text: string | undefined) => {
      if (run !== this.run) return;
      this.coming--;
      if (text) this.arrived.push(text);
      this.wake();
    };
    void answer.then(settle, () => settle(undefined));
  }

  /** The answers that came, removed from the box. */
  take(): string[] {
    return this.arrived.splice(0);
  }

  /** Resolves when an answer comes, when none is to come, or on reset(). */
  next(): Promise<void> {
    if (this.arrived.length || !this.coming) return Promise.resolve();
    return new Promise((resolve) => this.wakers.push(resolve));
  }

  /** A run starts, ends or is stopped: answers expected before do not count and are not delivered. */
  reset(): void {
    this.run++;
    this.coming = 0;
    this.arrived.length = 0;
    this.wake();
  }

  private wake(): void {
    for (const resolve of this.wakers.splice(0)) resolve();
  }
}
