# annotate-session

Tells the Herdr desktop annotate mod which session file this pi writes. It is the
pi half of one feature; the other half is [`herdr-app/mods/annotate`](../../../herdr-app/mods/annotate/).

Herdr starts each terminal with `HC_TERMINAL_ID`. The mod knows the terminal, but
not which session file belongs to it: two pi sessions, or a session and its
sub-agents, can share one folder. On every session start (startup, `/reload`,
`/new`, `/resume`, `/fork`) and every `/tree` move, this extension writes:

```
~/.pi/agent/herdr-terminals/<terminal>.json
{ terminal, session, cwd, pid, at, leaf, tip }
```

- `session`: the absolute session file, or null for `pi --no-session`.
- `leaf`, `tip`: the entry pi stands on, and the newest entry in the file at that
  time. `/tree` moves the leaf without writing to the file, so the reader follows
  the branch from `leaf` while the newest entry is still `tip`.
- On quit the record is removed if it still names this process.

Without `HC_TERMINAL_ID` (pi outside Herdr) the extension does nothing.

pi in a container: the launcher must pass the variable in, for example
`docker exec -e HC_TERMINAL_ID ...`.

## Tests

```
node --test pi/extensions/annotate-session/index.test.ts
```
