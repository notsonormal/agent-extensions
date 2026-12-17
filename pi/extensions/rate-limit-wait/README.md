# rate-limit-wait

Holds a pi run that hit the Anthropic 5-hour limit, and continues it when the
window resets. Moved here from chronicler-engine's `.pi/extensions/rate-limit-wait`.

- Every successful Anthropic response carries `anthropic-ratelimit-unified-*`
  headers. The extension writes them to `~/.pi/agent/rate-limit-wait.json`
  (`PI_RATE_LIMIT_WAIT_STATE` picks another file), which every pi process shares.
- When a run stops with the Anthropic `rate_limit_error` (after pi's own short
  retries), it waits until the 5-hour window resets, then sends one message so
  the model continues. It does not wait for a 7-day limit.
- A short wait holds the run: it waits inside the run, then continues it.
- A wait of more than 1 hour with a context of more than 80 000 tokens compacts
  first. The prompt cache does not live that long, so the first request after
  the reset writes the whole context to the cache again. A compacted context
  makes that write small. The run stops, `ctx.compact()` runs (pi-blackhole does
  the work when it is installed), and a new run starts at the reset. During the
  wait the editor is free and the status line shows the time left. A prompt you
  send during the wait ends it.
- Only a session that outlives its run compacts: the main session in the
  terminal, and a pi-inline-subagents child. A print or json run and a
  pi-herdr-delegate child hold. A child stays running through the wait, its row
  says `waiting for rate limit reset`, and it keeps its place in the run limit
  (`resume-slot.ts` is the contract between the two extensions).
- Escape during the run ends the wait. Escape during the compaction skips the
  compaction only: the run still resumes at the reset (`/rate-wait cancel`
  stops it). pi-blackhole declining a compaction reports the same cancel, so
  the extension cannot tell the two apart.
- `/rate-wait` shows the state. `/rate-wait now` ends the wait and retries at
  once. `/rate-wait cancel` ends the wait and lets the run stop.

[`pi-herdr-delegate`](../pi-herdr-delegate/) reads the same state file to pick
a role's spare model. `state.ts` is the one place that reads and writes it.

## Files

| File | Purpose |
|---|---|
| `index.ts` | The wait decision, the wait path (hold or compact), the waits and `/rate-wait` |
| `state.ts` | The shared state file (no pi imports) |
| `resume-slot.ts` | The mark that keeps an inline sub-agent running until its resume (no pi imports) |

## Tests

`lifecycle.test.ts` runs both wait paths in a real pi session, with pi's fake
provider in place of Anthropic and waits of a few seconds.

```
node --test pi/extensions/rate-limit-wait/*.test.ts
```
