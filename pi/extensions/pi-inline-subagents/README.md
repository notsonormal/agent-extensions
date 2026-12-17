# pi-inline-subagents

Minimal in-process sub-agents for pi, with a full-screen live view, in the style of
Claude Code. It was written as a replacement for the `pi-subagents` package, whose
inspector is a small box, not a full-screen view. Do not load both: they both
register a `subagent` tool.

## Use

| What | How |
|---|---|
| Start a sub-agent | The model calls the `subagent` tool: `description`, `task`, optional `role`, `model` (`provider/id`), `background` |
| Foreground | The tool call waits and returns the sub-agent's final answer and its id (`a3`) |
| Background | The call returns at once. The answer arrives later as a `subagent-result` message: at the next pause between tool calls when pi is busy, or as a new turn when it is idle. After Esc, an answer that came during the stopped run waits for your next message |
| Watch | `alt+a` or `/agents` opens the newest sub-agent full screen |
| Pick from the list | `↓` on an empty input selects a row · `↑`/`↓` move · `Enter` watches · `x` stops a running sub-agent or hides a finished row · `Esc` or any other key goes back to the input. In fullscreen mode a click on a row watches it |
| In the view | `PgUp`/`PgDn`, `↑`/`↓` or the wheel scroll · `Tab`/`Shift+Tab` switch sub-agent · `ctrl+o` expands tool output · type and `Enter` to steer (running only) · `Esc` back |
| Run limit | At most 5 sub-agents per provider run at once, counted over every pi process on the machine, delegates of [`pi-herdr-delegate`](../pi-herdr-delegate/) included. The rest wait in the queue of their provider, oldest first, and their row says `queued · place N` |
| Message or continue | The model calls `subagent_send`: `id`, `message`, optional `background`. A running sub-agent gets the message after its current step. A finished one is continued in its own conversation |
| Wait | The model calls `subagent_wait`: optional `ids` and `timeout` (seconds, default 600, at most 3600). It returns when those background sub-agents have answered, or at the timeout, with every answer that came |
| Stop | `x` in the list (a waiting sub-agent too), `Esc` in the main conversation for a foreground sub-agent, or the model calls `subagent_stop` with the id. Each stops the sub-agent and every sub-agent under it. All sub-agents stop when the pi session ends |

A widget below the editor lists running sub-agents, and for 30 seconds those that
failed or were stopped. A sub-agent that succeeds leaves the widget at once, and a hint
line says it finished. The view (`alt+a`, `/agents`, `Tab`) lists running sub-agents and
those that finished in the last 30 seconds. An older one leaves both lists and its
messages are freed. Its session file stays on disk. The view stays open when its
sub-agent finishes, and that sub-agent stays listed until you close the view. These
rules follow Claude Code's agent panel and `/tasks` list (`listing.ts`).
Each row shows id, role, description, model, current tool, tool count, context size and
run time. A sub-agent's sub-agents are indented under it, in both lists. A parent stays listed
while one of its sub-agents is listed. The view's top row shows id, role, description,
the parent's id, current tool, tool count, run
time, foreground or background, and position. Below the steer input, one row uses the
format of pi's own footer: tokens, cost and context on the left, `(provider) model •
thinking` on the right.

## Nesting

A sub-agent can start its own sub-agents, down to 2 levels below the main session.
The main session's sub-agents are level 1, theirs are level 2. Level 2 gets no
sub-agent tools. The limit is `MAX_DEPTH` in `tree.ts`. A sub-agent without the
`subagent` tool (level 2, or level 1 when its role or its parent leaves it out) is told
in its system prompt that it cannot start sub-agents.

| Tool | Does | Who has it |
|---|---|---|
| `subagent` | Starts a sub-agent, foreground or background | Main session and level 1 |
| `subagent_send` | Steers a running sub-agent, or continues a finished one with a new message | Main session and level 1 |
| `subagent_wait` | Waits for background sub-agents to answer, with a timeout, and returns their answers | Main session and level 1 |
| `subagent_stop` | Stops a sub-agent and every sub-agent under it | Main session and level 1 |

- **One manager.** The main session's extension owns every sub-agent at every level:
  one list, one id counter (ids are unique over the whole tree), one run limit. A
  sub-agent does not load this extension. It gets the four tools from its parent as
  `customTools`, and they call back into the same manager (`tools.ts`).
- **Control goes down, answers go up.** An agent can message and stop only the
  sub-agents it started itself. Another id gives an error that lists its own. A
  sub-agent never messages its parent. If it needs an answer, it finishes with the
  question as its answer, and the parent continues it with `subagent_send`.
- **Continue.** `subagent_send` to a finished sub-agent opens its session file again,
  with the same model, tools and role, and sends the message. Run time, tool count
  and cost add to the earlier ones. It is listed again in the widget and the view. A
  sub-agent without a session file (the parent has none), or whose file is missing or
  unreadable, cannot be continued: the call fails and the sub-agent stays as it was.
- **Background at every level.** A level-1 sub-agent can start background
  sub-agents. It does not finish while their answers are still to come.
- **When an answer enters.** Each parent, the main session included, holds the answers
  of its background sub-agents in one box (`answers.ts`) until it can take them in.
  During a run, the answers that came enter as one `subagent-result` message at the
  next pause between tool calls: a `turn_end` handler (`index.ts` for the main
  session, the inline extension in `child.ts` for a sub-agent) adds the message and
  asks pi for one more model call. A parent that is idle gets them as a new turn, also
  right after a compaction or a `/tree` summary ends. After Esc in the main session,
  answers wait for your next message, also those that come before you type it. The
  message names the sub-agents still running. A sub-agent is also told whether its run
  stays open, and that its parent receives only its last message. pi cannot add a
  message inside a tool call, so a long `bash` call delays an answer until it ends: a
  parent that cannot go on without an answer calls `subagent_wait`. The system prompt
  of a sub-agent that can delegate says its run stays open until its background
  sub-agents answer, and that its parent receives only its last message.
- **Each answer once.** An answer leaves the box once. When `subagent_send` continues
  a finished sub-agent whose answer has not entered yet, its result starts with that
  answer, and the answer is not sent again later. A `subagent_wait` result takes every
  answer in the box. An answer counts only for the run
  that started its sub-agent, so an answer that comes after a failed run does not
  enter a continue of it.
- **Who sent what.** A message sent with `subagent_send` while the sub-agent ran is
  reported with its answer as the parent's own message. Steering typed in the view is
  reported as the user's.
- **No agents outside the manager.** Every sub-agent's system prompt says to start
  sub-agents only with `subagent`, never to start `pi` or another agent from bash, and
  never to change permission settings to do so. This is a prompt rule, not a block.
- **Sub-agent tools.** A role that lists tools gets the sub-agent tools only when it
  names `subagent`. See Tools for the other tools.

## Tools

A sub-agent's tools come from its parent's tools at the moment of the call
(`toolsForChild` in `tree.ts`). Pi knows two sets of tools in a session: the
*registered* tools, which an extension can switch on, and the *active* tools, which
the model sees. pi-web-access, for one, registers `web_search` and its other web tools
but keeps only `web_enable` active until the model calls `web_enable`.

| Role | The sub-agent can register | Active at its start |
|---|---|---|
| Lists `tools` | Each listed tool that the parent has registered, active or not | All of them |
| No `tools` line, or no role | Every tool the parent has registered | The parent's active tools |

- So a role that names `web_search`, `ls` or `grep` gets it, even when the parent has
  not switched it on. A sub-agent without a role list can call a loader such as
  `web_enable` and get the tools the loader switches on.
- A listed tool that the parent has not registered at all cannot be given. The
  result of the `subagent` call then ends with one line that names it.
- A sub-agent never gets a tool its parent has not registered.
- A sub-agent does not load some extensions (How it works), the terminal trackers for
  one. Their tools count as not registered in the parent: a role that names such a
  tool gets the line above, and a sub-agent without a role list does not start with
  it (`loadableTools` in `tree.ts`). The tool's extension is pi's
  `sourceInfo.path`, checked with the rule the child loads its extensions by
  (`skip.ts`).
- A continued sub-agent (`subagent_send` to a finished one) keeps the two tool sets
  of its first start. They do not follow the parent's tools at the time of the
  message, so a session's tools do not change under it. Each run begins with the
  first start set, before the child's extensions start (`Child.create` in `child.ts`).
  This has no automated test: `child.ts` imports pi.
- The sub-agent tools follow their own rules (Nesting): the level, and `subagent`
  active in the parent.
- A role must not list `web_enable` beside the web tools. pi-web-access would then
  switch the web tools off when the sub-agent starts. List the web tools alone.
- Pi switches on every tool a session may register when it builds the tool list, and
  again at each later refresh: when an extension registers a tool after the start, or
  calls `refreshTools`. The extension sets the start set right after it creates the
  session, before the sub-agent's extensions start, so their `session_start` handlers
  see it. For a sub-agent without a role list, a later refresh makes every tool the
  parent registered active, not only those the parent had active. It never adds a tool
  outside that set. For a role that lists tools, both sets are the same, so a refresh
  changes nothing.

## Run limit

A provider limits concurrent requests per account, whichever pi session they come
from. So the limit is that of `pi-herdr-delegate`, and both extensions share its
places (`run-limit.ts`). Each sub-agent writes a job folder
`~/.pi/agent/delegate/inline-<id>/job.json` and claims a place under the lock file
`~/.pi/agent/delegate/.queue.lock`. The provider is that of the sub-agent's model.

- A sub-agent that must wait shows `queued · place N` in the list. A background call
  answers that it is queued and at which place. A foreground call waits.
- A waiting sub-agent asks again every 2 seconds, because a place that another pi
  process frees sends no signal. A place freed in this process lets the next one start
  at once.
- The folder is removed when the sub-agent ends. Its `job.json` has `inProcess`, so a
  place of a pi process that died is free at once. The next pi process that loads the
  extension removes such folders. `job.json` also holds the start time of the pi
  process, so a later process that gets the same pid does not keep the place taken.
- A sub-agent takes no place when neither the parent, its role nor the call names a
  model, because pi picks the model inside the child.
- **The wait rule.** The limit counts every level. A sub-agent gives its place up while
  it waits on its own sub-agents: during a foreground `subagent` or `subagent_send`
  call, while it waits for background answers, and during `subagent_wait`. Its row then says `waiting for a3`.
  It keeps its place while rate-limit-wait waits for the limit reset after a compaction (row: `waiting for rate
  limit reset`): a sub-agent that took the place would hit the same limit.
  When the wait ends, it claims a place again with the time it first queued, so it is
  first in its provider's queue (`queued · place N` if the provider is full). Once it
  has the place, its row says `running` until its next step. With parallel waits, the
  place goes at the first and comes back after the last, and claims run one at a time,
  so a sub-agent never holds two places (`place-holder.ts`). A sub-agent at the bottom
  of the tree never waits on others, so the tree always finishes and cannot deadlock
  on the limit.
- If the claim back fails (the lock cannot be taken), the parent still gets its
  sub-agent's answer, with a note that it now runs outside the run limit.
- A sub-agent stopped while it claims its place gives the place up at once and does
  not wait for it.

## Terminal status

pi reports its state to the terminal (OSC 7501). Herdr shows it on the tab. pi alone
would report `done` when the parent's turn ends, even while background sub-agents
still work. The extension then reports `working` with the message `N sub-agents
running`. When a result arrives, the parent's turn makes pi report normally again.

The sub-agents do not appear in Herdr's agents list. Herdr lists only terminals that an
agent started with `hc run`, and these sub-agents have no terminal.

## Task after a compaction

A sub-agent's task is its first message. When its conversation is compacted, the
summary keeps only the start of that message, so the steps at the end of a long task
can be lost, and the sub-agent may end without doing them and without saying so.
So every sub-agent (nested ones too) loads a small inline extension (`pin-task.ts`,
wired in `child.ts`) that handles pi's `context` event: when the messages hold a
compaction summary and no user message holds the whole task, it adds one user message
with the full task right after the last summary, for that model call only. Nothing is
written to the session file, and the position is fixed, so the prompt cache prefix
stays the same from turn to turn.

It does nothing when the sub-agent has not compacted, when a kept user message
already holds the whole task, and for the main session. Later messages (steers,
`subagent_send`, background answers) are not the task and are never repeated. A
continued sub-agent keeps its first task.

## Roles

Claude Code-style Markdown files: `~/.pi/agent/agents/<name>.md` (global) and
`.pi/agents/<name>.md` (project, wins on a name clash). Frontmatter keys read:
`name`, `description`, `model`, `tools` (comma list, `[a, "b"]` flow array or `- a` block list), `thinking`. The body is appended
to the sub-agent's system prompt. Other keys, such as `permission`, are ignored.

## How it works

- A sub-agent is an `AgentSession` created in the pi process (`createAgentSession`). It
  is not a separate process and has no terminal.
- It gets the parent's model and thinking level unless its role or the call says
  otherwise, and the project's `AGENTS.md`. Its tools come from the parent's
  registered and active tools at the moment of the call (see Tools).
- Role files are read again on each call, so an edited role needs no restart.
- Its requests ask for the 5-minute prompt cache, even when the shell exports
  `PI_CACHE_RETENTION=long` for the main agent. A sub-agent has no long pauses, so the
  dearer 1-hour cache write never pays for itself (`cache.ts`).
- This extension is not loaded in the child (see Nesting for the tools it gets
  instead). The extension finds itself by its own folder, so this works wherever pi
  installed it. `annotate-session` (and its old name `herdr-session`) is not
  loaded either, so a child never replaces the terminal's session record.
- `pi-session-search` is loaded in the child, and its three tools (`session_search`,
  `session_list`, `session_read`) can be named in a role. Env and TTY checks do not
  see an in-process child, so `session-ids.ts` tells it: before a child's extensions
  start, its session id goes into `globalThis[Symbol.for("pi.subagentSessionIds")]`
  (a `Set<string>`), and leaves it when the session ends. A marked session's copy of
  pi-session-search registers the tools and answers them from the parent's index: no
  second index, no sync, no "Recent Sessions" primer. This needs a pi-session-search
  that reads the set (its `src/subagent-share.ts`); an older one in the child opens
  its own index and syncs it.
- When a child ends, its extensions get `session_shutdown` before the session is
  disposed, as when pi ends its own session. `dispose()` alone marks their ctx stale
  without telling them, so a timer of an extension that then touches the ctx throws,
  and that throw can crash pi.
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
- A child has no UI. An extension in the child that asks the user, such as
  `pi-permission-system` with an `ask` rule, gets no answer, and the call is denied.
  A project whose policy asks for `subagent` therefore keeps its sub-agents from
  delegating.

## Limits

- Print mode (`pi -p`) exits when the main session finishes, which aborts its background
  sub-agents. Background sub-agents of a level-1 sub-agent are fine: it waits for them.
- The view only shows sub-agents started by this pi process. Older ones are files.
- If a dialog opens and closes while the parent is idle, pi reports its own state
  again and the `working` report is lost until the next turn.
- The click on a widget row is untested. Key selection is tested.
- After editing these files, restart pi. A `/reload` in a test kept running the old code.

## Files

| File | Purpose |
|---|---|
| `index.ts` | The manager: records and display list, the main session as a caller, background delivery, widget keys, terminal status, `alt+a` and `/agents` |
| `tools.ts` | `subagent`, `subagent_send`, `subagent_wait` and `subagent_stop`, made for one caller (the main session or a sub-agent) |
| `tree.ts` | Depth limit, the tools of a new sub-agent (without those of extensions it does not load), ownership, stop order, tree order and the sub-agent prompt (pure, no pi imports) |
| `widget.ts` | The list below the editor |
| `child.ts` | One sub-agent: session creation, run loop with background answers and rate-limit resumes, continue, steer, stop of a subtree |
| `place-holder.ts` | A sub-agent's place in the run limit over its runs: given up during waits, claimed back after (no pi imports) |
| `answers.ts` | The answers of a parent's background sub-agents, by sub-agent id and per run, and the message that brings them in (pure, no pi imports) |
| `viewer.ts` | Full-screen view and steer input |
| `roles.ts` | Role file parsing |
| `selection.ts` | Key logic of the list selection (pure, no pi imports) |
| `listing.ts` | Which sub-agents the widget and the view list (pure, no pi imports) |
| `cache.ts` | Prompt cache length of a sub-agent's requests (pure, no pi imports) |
| `format.ts` | Token, time, error, steer, label, end-of-run, answer message and wait text (pure, no pi imports) |
| `pin-task.ts` | The task put back after a compaction (pure, no pi imports) |
| `skip.ts` | Which extensions a child must not load (pure, no pi imports) |
| `run-limit.ts` | The run limit per provider over every pi process, on the places of `pi-herdr-delegate` (no pi imports) |
| `pin-task.test.ts` | Tests of `pin-task.ts` |
| `answers.test.ts` | Tests of `answers.ts` |
| `index.test.ts` | Tests of `cache.ts`, `listing.ts`, `roles.ts`, `tree.ts`, `selection.ts`, `format.ts`, `skip.ts`, `run-limit.ts` and `place-holder.ts` |

## Tests

```sh
node --test pi/extensions/pi-inline-subagents/*.test.ts
```

Plain node cannot load pi's packages here, so only the pure modules have
automated tests. The wait-and-claim-back protocol and the per-run answers are pure
modules for that reason, and their tests run the real code. Nesting, the run loop with background answers and `subagent_send`
were tested with `pi -p` (main → level 1 → a foreground and a background level 2,
then a continue of level 1). The tool sets of a sub-agent (Tools) were checked against pi
1.8.0 and pi-web-access 0.48.0 in an in-memory session that loaded only pi-web-access:
a role with the web tools has them active, and a sub-agent without a role list starts
with `web_enable` only and gets the web tools from it. The tool, the view, the widget and the terminal status were tested by
hand in a pi window driven with `hc`.
