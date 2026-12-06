# pi-herdr-delegate

Sub-agents for pi in the Herdr TUI. Each sub-agent is a real pi process in its
own Herdr pane, in an "agents" tab, so you watch it there. Moved here from
chronicler-engine's `.pi/extensions/delegate`.

It works only when pi runs inside the Herdr TUI (`herdr`), which sets
`HERDR_ENV=1`, `HERDR_PANE_ID` and `HERDR_WORKSPACE_ID`. Herdr desktop terminals
(herdr-core) do not set them, so there it registers no tools. For sub-agents in
a Herdr desktop terminal, use [`pi-inline-subagents`](../pi-inline-subagents/).
Do not load both in one project.

## Use

| What | How |
|---|---|
| Start | The model calls `delegate`: `task`, optional `role`, `files`. The call returns at once. The agent's last message comes back later as a `delegate-result` message, which starts a turn. |
| Stop | The model calls `delegate_cancel` with the id. No result follows. |
| Queue | At most 5 agents per provider run at once, counted over every pi process on the machine (lock file `~/.pi/agent/delegate/.queue.lock`). Sub-agents of [`pi-inline-subagents`](../pi-inline-subagents/) take the same places. The rest wait in order. |
| Roles | `~/.pi/agent/agents/*.md` and `<project>/.pi/agents/*.md`. Read: `name`, `model`, `thinking`, `tools`, and `spare_model`. |
| Spare model | A role's `spare_model` runs when the Anthropic subscription has spare 5-hour capacity. That needs the state file of [`rate-limit-wait`](../rate-limit-wait/), so load both. |
| A child at a prompt | The parent reads the child's pane and quotes its last lines. |

Job folders: `~/.pi/agent/delegate/<id>/` (`job.json`, `task.md`,
`result.json`, `exit`, `status.json`, `pane-gone`). A child sees `task`,
`files` and the project instructions, not the parent's conversation. A child
registers no tools, so it cannot delegate.

## Tests

```
node --test pi/extensions/pi-herdr-delegate/lib.test.ts
```

`lib.ts` holds the logic with the job root and the herdr call passed in.
`index.ts` (the pi wiring and the real `herdr` calls) has no automated test.
