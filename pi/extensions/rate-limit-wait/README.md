# rate-limit-wait

Holds a pi run that hit the Anthropic 5-hour limit, and continues it when the
window resets. Moved here from chronicler-engine's `.pi/extensions/rate-limit-wait`.

- Every successful Anthropic response carries `anthropic-ratelimit-unified-*`
  headers. The extension writes them to `~/.pi/agent/rate-limit-wait.json`
  (`PI_RATE_LIMIT_WAIT_STATE` picks another file), which every pi process shares.
- When a run stops with the Anthropic `rate_limit_error` (after pi's own short
  retries), it waits until the 5-hour window resets, then adds one message and
  continues the run. It does not wait for a 7-day limit.
- `/rate-wait` shows the state. `/rate-wait now` ends the wait and retries at
  once. `/rate-wait cancel` ends the wait and lets the run stop.

[`pi-herdr-delegate`](../pi-herdr-delegate/) reads the same state file to pick
a role's spare model. `state.ts` is the one place that reads and writes it.

## Tests

```
node --test pi/extensions/rate-limit-wait/*.test.ts
```
