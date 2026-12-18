# neuralwatt-daily

A virtual model that spends NeuralWatt's daily free energy on DeepSeek V4.1
Flash and switches to OpenCode Go while the grant still has headroom.

| | model |
| --- | --- |
| Virtual (use this in a role) | `nw-daily/deepseek-v4.1-flash` |
| Primary | `neuralwatt/deepseek-v4.1-flash` |
| Fallback | `opencode-go/deepseek-v4.1-flash` |

## How it chooses

Each request reads the quota from `GET https://api.neuralwatt.com/v1/quota`,
using the `neuralwatt` provider auth from `~/.pi/agent/models.json`
(`$NEURALWATT_API_KEY`). It routes to NeuralWatt only when all of these hold:

- the time is before **2027-04-01T00:00:00Z** (UTC: after March 31, 2027);
- `daily_free_energy` is present and `model_labels` includes
  `DeepSeek-V4.1-Flash`;
- `kwh_remaining` is above **10% of `kwh_included`**: 10 Wh on a 100 Wh
  weekday grant, 15 Wh on a 150 Wh weekend grant.

Otherwise it routes to OpenCode Go. A missing API key, network error, timeout,
HTTP error or malformed quota also falls back to OpenCode Go: the router never
uses stale quota to spend paid credit.

The reserve covers requests already in flight plus the 15-second cache and the
quota endpoint's documented lag of up to 30 seconds. A retry after a failed
NeuralWatt request routes directly to OpenCode Go. Quota fetch failures are
cached for the same 15 seconds so concurrent processes do not retry the
endpoint.

## Quota cache

The parsed quota is cached in `~/.pi/agent/neuralwatt-daily-quota.json` for 15
seconds. A lock file makes concurrent Pi processes, including sub-agents and
separate `pi-herdr-delegate` processes, share one fetch. The endpoint allows
one request per second per customer.

## Thinking levels

The virtual model offers `low`, `high` and `max`. Both physical models support
those levels. The NeuralWatt `deepseek-v4.1-flash` entry in
`~/.pi/agent/models.json` needs a `thinkingLevelMap` so `max` reaches NeuralWatt
as `max` instead of being clamped to `high`.

Example role frontmatter:

```yaml
---
name: implementer
model: nw-daily/deepseek-v4.1-flash
thinking: high
---
```

## Tests

```
node --test pi/extensions/neuralwatt-daily/*.test.ts
```

This covers `quota.ts` and `cache.ts`. `index.ts` wires the virtual model into
Pi, resolves provider auth and fetches the quota; it is tested by hand with
`pi --list-models`, a request through `nw-daily/deepseek-v4.1-flash`, and an
inline subagent using a role on the virtual model.
