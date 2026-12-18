# agent-extensions

Extensions for the [pi](https://github.com/earendil-works/pi) coding agent, and
mods for the Herdr desktop app that work with them.

| Part | Folder | What it does |
|---|---|---|
| pi-inline-subagents | [`pi/extensions/pi-inline-subagents`](pi/extensions/pi-inline-subagents/) | In-process sub-agents with a full-screen live view, in the style of Claude Code. Foreground or background, named roles, steering. |
| pi-herdr-delegate | [`pi/extensions/pi-herdr-delegate`](pi/extensions/pi-herdr-delegate/) | Sub-agents as real pi processes in Herdr TUI panes, with a queue per provider and a spare model. Works only inside the Herdr TUI, not in Herdr desktop terminals. |
| rate-limit-wait | [`pi/extensions/rate-limit-wait`](pi/extensions/rate-limit-wait/) | Waits out the Anthropic 5-hour limit and continues the run after the reset, compacting a large context before a long wait. Writes the state file that pi-herdr-delegate reads. |
| annotate-session | [`pi/extensions/annotate-session`](pi/extensions/annotate-session/) | Records which session file the pi in a Herdr terminal writes. Needed by the annotate mod. |
| edit-diff | [`pi/extensions/edit-diff`](pi/extensions/edit-diff/) | Rewrites an edit's result text to include the diff pi already computes, so the model sees what changed. |
| neuralwatt-daily | [`pi/extensions/neuralwatt-daily`](pi/extensions/neuralwatt-daily/) | Virtual DeepSeek V4.1 Flash model that spends NeuralWatt's daily free energy and switches to OpenCode Go while the grant still has headroom. |
| annotate (Herdr mod) | [`herdr-app/mods/annotate`](herdr-app/mods/annotate/) | Annotate pi's replies in the Herdr desktop app (👍, 💬, ✗ per block or selection) and send the notes to pi, in the format of Herdr Annotate. |

## Install the pi extensions

The root `package.json` is a pi package. It lists only the extensions under
`pi/`; pi ignores the other folders.

```
pi install git:github.com/notsonormal/agent-extensions@v0.1.3       # all projects
pi install -l git:github.com/notsonormal/agent-extensions@v0.1.3    # this project only
```

A pinned ref (`@v0.1.3`) does not change on `pi update`. To load only some of the
extensions, filter the package in `settings.json`:

```json
{
  "packages": [
    {
      "source": "git:github.com/notsonormal/agent-extensions@v0.1.3",
      "extensions": ["pi/extensions/annotate-session/index.ts"]
    }
  ]
}
```

`pi-inline-subagents` registers a `subagent` tool. Do not load it next to another
sub-agent package that registers the same tool name. Load only one of
`pi-inline-subagents` and `pi-herdr-delegate` in a project. Load
`rate-limit-wait` with `pi-herdr-delegate` if a role has a `spare_model`.

A project without a filter loads every extension in the list. Since `v0.1.3`
that includes `pi-herdr-delegate` and `rate-limit-wait`, so add a filter when
you move a project from an older tag.

### Move a project to a new tag

A change of the tag in `settings.json` does not update pi's copy of the package
(`.pi/git/` for a project, the agent folder for all projects). A restart still
loads the old copy. On each machine, after you change the tag, run:

```
pi update --extension git:github.com/notsonormal/agent-extensions@<new tag> --approve
```

Then restart pi.

## Install the Herdr desktop mods

The Herdr desktop app has no install from git. Clone this repo, then:

```
bash scripts/install-herdr-mods.sh          # all mods
bash scripts/install-herdr-mods.sh --diff   # show what would change
```

The script copies each mod to `~/.config/herdr-app/mods/<name>/` (or
`$HERDR_APP_HOME/mods`), keeps replaced files in `backups/`, and runs
`herdr-app check`. Each mod's README lists the rest of its setup.

## Tests

```
npm test
```

This runs `node --test` over the pi extensions and the mods, then the type
check of `pi/`. Node 22.18 or later runs the `.ts` tests without a build step.
The parts that import pi or Herdr packages are tested by hand; each README says
which.

The type check (`npm run typecheck`) takes the types of the pi packages from the
Pi installed on this machine, not from npm, so it needs an installed Pi at
`~/.pi/agent/install`. It reads the version from
`~/.pi/agent/install/current-version` and resolves `@earendil-works/*`, `typebox`
and `@types/node` from that release. Without an installed Pi it prints one line
and fails.

## Scripts

`node scripts/edit-rereads.mjs [--since YYYY-MM-DD]` measures how often the agent
re-reads a file after editing it in pi session logs, separately for bare success
and diff shown results.
