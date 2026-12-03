# agent-extensions

Extensions for the [pi](https://github.com/earendil-works/pi) coding agent, and
mods for the Herdr desktop app that work with them.

| Part | Folder | What it does |
|---|---|---|
| pi-inline-subagents | [`pi/extensions/pi-inline-subagents`](pi/extensions/pi-inline-subagents/) | In-process sub-agents with a full-screen live view, in the style of Claude Code. Foreground or background, named roles, steering. |
| annotate-session | [`pi/extensions/annotate-session`](pi/extensions/annotate-session/) | Records which session file the pi in a Herdr terminal writes. Needed by the annotate mod. |
| annotate (Herdr mod) | [`herdr-app/mods/annotate`](herdr-app/mods/annotate/) | Annotate pi's replies in the Herdr desktop app (👍, 💬, ✗ per block or selection) and send the notes to pi, in the format of Herdr Annotate. |

## Install the pi extensions

The root `package.json` is a pi package. It lists only the extensions under
`pi/`; pi ignores the other folders.

```
pi install git:github.com/notsonormal/agent-extensions@v0.1.0       # all projects
pi install -l git:github.com/notsonormal/agent-extensions@v0.1.0    # this project only
```

A pinned ref (`@v0.1.0`) does not change on `pi update`. To load only some of the
extensions, filter the package in `settings.json`:

```json
{
  "packages": [
    {
      "source": "git:github.com/notsonormal/agent-extensions@v0.1.0",
      "extensions": ["pi/extensions/annotate-session/index.ts"]
    }
  ]
}
```

`pi-inline-subagents` registers a `subagent` tool. Do not load it next to another
sub-agent package that registers the same tool name.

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

This runs `node --test` over the pi extensions and the mods. Node 22.18 or later
runs the `.ts` tests without a build step. The parts that import pi or Herdr
packages are tested by hand; each README says which.
