# pi-inline-subagents

Minimal in-process sub-agents for pi, with a full-screen live view, in the style of
Claude Code. It was written as a replacement for the `pi-subagents` package, whose
inspector is a small box, not a full-screen view. Do not load both: they both
register a `subagent` tool.

## Use

| What | How |
|---|---|
| Start a sub-agent | The model calls the `subagent` tool: `description`, `task`, optional `role`, `model` (`provider/id`), `background` |
| Foreground | The tool call waits and returns the sub-agent's final answer |
| Background | The call returns at once. The answer arrives later as a `subagent-result` message, which starts a turn if pi is idle |
| Watch | `alt+a` or `/agents` opens the newest sub-agent full screen |
| Pick from the list | `↓` on an empty input selects a row · `↑`/`↓` move · `Enter` watches · `x` stops a running sub-agent or hides a finished row · `Esc` or any other key goes back to the input. In fullscreen mode a click on a row watches it |
| In the view | `PgUp`/`PgDn`, `↑`/`↓` or the wheel scroll · `Tab`/`Shift+Tab` switch sub-agent · `ctrl+o` expands tool output · type and `Enter` to steer (running only) · `Esc` back |
| Stop | `x` in the list, or `Esc` in the main conversation for a foreground sub-agent. All sub-agents stop when the pi session ends |

A widget below the editor lists running sub-agents, and for 30 seconds those that
failed or were stopped. A sub-agent that succeeds leaves the widget at once, and a hint
line says it finished. The view (`alt+a`, `/agents`, `Tab`) lists running sub-agents and
those that finished in the last 30 seconds. An older one leaves both lists and its
messages are freed. Its session file stays on disk. The view stays open when its
sub-agent finishes, and that sub-agent stays listed until you close the view. These
rules follow Claude Code's agent panel and `/tasks` list (`listing.ts`).
Each row shows role, description, model, current tool, tool count, context size and
run time. The view's top row shows role, description, current tool, tool count, run
time, foreground or background, and position. Below the steer input, one row uses the
format of pi's own footer: tokens, cost and context on the left, `(provider) model •
thinking` on the right.

## Terminal status

pi reports its state to the terminal (OSC 7501). Herdr shows it on the tab. pi alone
would report `done` when the parent's turn ends, even while background sub-agents
still work. The extension then reports `working` with the message `N sub-agents
running`. When a result arrives, the parent's turn makes pi report normally again.

The sub-agents do not appear in Herdr's agents list. Herdr lists only terminals that an
agent started with `hc run`, and these sub-agents have no terminal.

## Roles

Claude Code-style Markdown files: `~/.pi/agent/agents/<name>.md` (global) and
`.pi/agents/<name>.md` (project, wins on a name clash). Frontmatter keys read:
`name`, `description`, `model`, `tools` (comma list, `[a, "b"]` flow array or `- a` block list), `thinking`. The body is appended
to the sub-agent's system prompt. Other keys, such as `permission`, are ignored.

## How it works

- A sub-agent is an `AgentSession` created in the pi process (`createAgentSession`). It
  is not a separate process and has no terminal.
- It gets the parent's model and thinking level unless its role or the call says
  otherwise, and the project's `AGENTS.md`. It gets the parent's active tools at the
  moment of the call, narrowed by the role's `tools`. It never gets a tool the parent
  does not have, so a parent in plan mode starts read-only children.
- Role files are read again on each call, so an edited role needs no restart.
- Its requests ask for the 5-minute prompt cache, even when the shell exports
  `PI_CACHE_RETENTION=long` for the main agent. A sub-agent has no long pauses, so the
  dearer 1-hour cache write never pays for itself (`cache.ts`).
- It cannot start sub-agents: the `subagent` tool is excluded and this extension is not
  loaded in the child. The extension finds itself by its own folder, so this works
  wherever pi installed it. `annotate-session` (and its old name `herdr-session`) is not
  loaded either, so a child never replaces the terminal's session record.
- Its session file is `<parent session>/<time>_<id>.jsonl`, with `parentSession` in the
  header and the name `subagent · <role> · <description>`. `pi --session <file>` opens
  a finished one in the full UI.
- It compacts on its own, like any pi session, with the same `settings.json`. Per-model
  `compaction.modelOverrides` follow the child's model, not the parent's.
- pi-blackhole loads in the child and detects it as a sub-agent without a marker: the
  child starts with reason `startup` and a session id that differs from the parent's
  registered root (`session:root_ancestor_mismatch`). It then skips observational
  memory in the child (`subagent.memory_skipped`). Tested with `PI_BLACKHOLE_DEBUG_LOG=1`.
- The view draws the live session with pi's own message components. It is an overlay
  because, in fullscreen mode, only a focused overlay gets `PgUp`/`PgDn` before the
  parent transcript.
- Steering typed in the view is reported to the parent with the answer, so the parent
  knows the instruction came from the user.

## Limits

- Print mode (`pi -p`) exits when the parent finishes, which aborts background sub-agents.
- The view only shows sub-agents started by this pi process. Older ones are files.
- If a dialog opens and closes while the parent is idle, pi reports its own state
  again and the `working` report is lost until the next turn.
- The click on a widget row is untested. Key selection is tested.
- After editing these files, restart pi. A `/reload` in a test kept running the old code.

## Files

| File | Purpose |
|---|---|
| `index.ts` | Tool, background delivery, widget keys, terminal status, `alt+a` and `/agents` |
| `widget.ts` | The list below the editor |
| `child.ts` | One sub-agent: session creation, run, steer, abort |
| `viewer.ts` | Full-screen view and steer input |
| `roles.ts` | Role file parsing and the child's tool set |
| `selection.ts` | Key logic of the list selection (pure, no pi imports) |
| `listing.ts` | Which sub-agents the widget and the view list (pure, no pi imports) |
| `cache.ts` | Prompt cache length of a sub-agent's requests (pure, no pi imports) |
| `format.ts` | Token, time and error text (pure, no pi imports) |
| `skip.ts` | Which extensions a child must not load (pure, no pi imports) |
| `index.test.ts` | Tests of `cache.ts`, `listing.ts`, `roles.ts`, `selection.ts`, `format.ts` and `skip.ts` |

## Tests

```sh
node --test pi/extensions/pi-inline-subagents/index.test.ts
```

Plain node cannot load pi's packages here, so only the pure modules have
automated tests. The tool, the view, the widget and the terminal status were tested by
hand in a pi window driven with `hc`.
