# annotate

Annotate pi's replies in the Herdr desktop app, then send the notes to pi as
its next message. It is a desktop version of the reply review in Herdr Annotate
(`plannotator/herdr-annotate`, which runs `plannotator-tui hc last`), which works
only in the Herdr TUI. A typical use: answer a grill-with-docs question list by
marking options.

The rule for this mod: it works as Herdr Annotate does. Each difference has a
reason that comes from the desktop app, or is a user decision. The list is in
"Differences from Herdr Annotate" below. Source checked: plannotator-tui at
commit `64f02e7` (2026-11-29).

## Install

1. pi side: load the `annotate-session` extension of this repo in each project
   whose pi you want to annotate (see the repo README).
2. Herdr side: `bash scripts/install-herdr-mods.sh` from the repo root copies this
   mod to `~/.config/herdr-app/mods/annotate/` and runs `herdr-app check`.
3. Bind a key in `~/.config/herdr-app/keys.json`, global section:
   `"ctrl-shift-a": "mod.open:annotate"`.
4. Only for pi in a container: list it in `~/.config/herdr-app/annotate.json`:
   ```json
   { "containers": [{ "machine": "my-server", "service": "ai-dev", "container": "ai-dev" }] }
   ```
   `machine` is the Herdr machine name (`null` for this computer), `service` a word
   in the foreground `docker ... exec` command line, and `container` the name for
   `docker exec`.

## Use

1. Focus the pi terminal and press `ctrl-shift-a` (or the palette entry
   "Annotate pi's last reply").
2. When pi has more than one reply, the picker comes first: "Which message?",
   pi's last 25 replies, newest first, as `HH:MM  first line`. `↑`/`↓` (also
   `PageUp`, `PageDown`, `Home`, `End`) preview a reply on the left. `Enter` or
   a click opens it. `Esc` goes back to the reply that was open (at first, the
   newest). `P` or **Messages (P)** opens the picker again.
3. Each paragraph, heading, list item (nested items too), table and code block
   is a block. Hover a block for 👍 looks good, 💬 comment, ✗ remove.
   Or select text in a block and use the bar that appears above the footer.
   A block or a selection holds one verdict: a new 👍 or ✗ replaces the other
   one. Click 👍 again to clear it. 💬 comments add up.
4. Click a note to edit it, `×` to delete it. `Ctrl+Enter` saves a comment.
5. **Send** (or `Ctrl+Enter` outside the comment box) types the feedback into
   the pi terminal with `hc send`. The popup stays open, and the sent notes
   show "sent". **Send & close** (`Ctrl+Shift+Enter`) closes it after a
   successful send. **Copy** puts the same text on the clipboard. `Esc` closes.

## What a send covers

As Herdr Annotate's reply review (scope "All"):

- The open reply's notes, all of them, sent before or not.
- Every other reply with a note that is not sent yet, with all its notes.
- A note that you change after a send counts as not sent.

## The message

The same format as Herdr Annotate (`export.rs`):

````
# Annotations on pi · last message

## Annotation 1 (line 3)
Comment on: "login page"
> Which page?
> Be specific.

## Annotation 2 (line 5)
Remove this:
```
Drop the `legacy` path.
```
> I don't want this.
````

- The quote is the reply's own text there, Markdown included, never shortened.
  "Comment on" and "Looks good" put it on one line; "Remove this" puts it in a
  code fence that is longer than any backtick run in the quote.
- Line numbers count lines of the reply.
- Notes are in reply order.
- With notes on two or more replies, each reply gets its own section, named
  `pi · message 2 of 25 ("first line")` as the picker numbers it.

## How it finds the replies

The popup always shows the session of the terminal that opened it. It never
guesses and never offers other sessions.

- pi reports its session. The `annotate-session` pi extension
  (`pi/extensions/annotate-session/` in this repo) writes `~/.pi/agent/herdr-terminals/<terminal id>.json` on each session start
  (startup, `/reload`, `/new`, `/resume`, `/fork`) and on each `/tree` move.
  The terminal id is Herdr's `HC_TERMINAL_ID`. The record names the session
  file, pi's current entry (`leaf`) and the newest entry at that time (`tip`).
- The terminal comes from `focused()` when the popup opens. `hc get` gives its
  id, its start time and its foreground program.
- pi in a container (`docker ... exec ... <service> pi` or `... <service> bash`):
  the record is read inside the container. `~/.config/herdr-app/annotate.json`
  lists the containers. The launcher must pass `HC_TERMINAL_ID` into the
  container (`docker exec -e HC_TERMINAL_ID ...`); a pi started by hand in that
  bash inherits it.
- A small Node script runs where pi runs (`node`, or `docker exec <container> node`).
  It reads the record, then the session file with `reader.js`.
- `reader.js` reads as Herdr Annotate does: only the replies on the branch pi
  stands on (the `parentId` chain), newest first. After a `/tree` move, the
  branch starts at `leaf` until pi writes a new entry. A record from before the
  `/tree` support has no `leaf`; then the newest entry's branch is read.
- A record is stale when it is older than the terminal or its pi process has
  exited. The popup then asks for `/reload` and shows no reply.
- With no record, the popup says so. Run `/reload` in pi. A pi without the
  extension, or in a container that did not get `HC_TERMINAL_ID`, cannot report
  its session.

## Before a send

As Herdr Annotate (`hc/agent.rs`), the terminal must still be live, its
foreground process must be the one it had when the popup opened, and pi must
have reported its state to hc. `hc send` itself refuses when pi is at a dialog,
and waits while pi's prompt holds unsent text. When nothing could reach pi
(the checks fail, or hc says the terminal or machine is gone), the popup copies
the message to the clipboard and says so. The notes stay unsent.

## Differences from Herdr Annotate

| Difference | Reason |
|---|---|
| The picker is in the notes panel's place, beside the preview, not a box over the reply. | The popup is already an overlay. The list beside the preview leaves the preview uncovered. |
| Notes are kept per reply in `localStorage`, not only in memory. | The popup closes on `Esc` or a click outside. That must not lose notes. |
| One 👍 or ✗ per block or selection. | User decision. |
| Notes on one older reply are headed `pi · message N of M ("first line")`, not `pi · last message`. | pi reads "last message" as its newest reply, so the line numbers would point into the wrong reply. Herdr Annotate names every lone reply "last message" (`last/mod.rs`). |
| One check more before a send: pi's status must be present. | For pi in a container the foreground process is the host's `docker compose exec`. It stays when pi quits to the container's bash, and `reported` stays true. Only `status` turns null (tested 2026-11-29). |
| Keys: `ctrl-shift-a` opens, `Ctrl+Enter` sends, `Ctrl+Shift+Enter` sends and closes, `P` opens the picker. | The desktop app has no Herdr TUI prefix keys. |
| Notes are made on blocks and selections, not on lines with a cursor. | The desktop app shows rendered Markdown, not a text grid. |

## Limits

- It reads finished assistant messages. While pi is still working, the newest
  reply can be missing.
- Only pi with the `annotate-session` extension can be annotated. A pi started
  before an extension change needs `/reload`.
- On Windows, closing a tab ends pi without a quit event, so its record stays.
  The mod ignores it (the process has exited), and the next pi in a terminal
  with that id replaces it.
- Closing a Herdr tab does not end a pi in a container: the `docker
  compose exec` ends, and pi keeps running with no terminal. Its record then
  points at a terminal that no longer exists; a new terminal with that id is
  younger than the record, so the mod ignores it.

## Tests

- Node: `node --test herdr-app/mods/annotate/test/*.test.js` from the repo root.
  `reader.js` (branch, `/tree` leaf and tip, pick limit, broken chain),
  `blocks.js` (verbatim quotes and line numbers for blocks and selections),
  `feedback.js` (verdict rules, the message format, sections for two replies,
  sent notes), `config.js` (the container file) and `deliver.js` and
  `sessions.js` with a fake `herdr` module (each check and each `hc` error kind).
- Window, 2026-11-29: the picker opened first with 25 replies of the local pi.
  Picker keys, clicks, the sent marks and a send with this version were not
  tested in the window yet.
- Earlier versions, 2026-11-29: a real pi on this computer and in a container
  on another machine (the popup showed the reply), a pi with no record (the
  message), a send to a local pi and to a container pi, and a pi started by
  hand in a container shell tab.

## Files

| File | Role |
|---|---|
| `main.js` | The popup: picker, blocks, notes, editor, send. |
| `sessions.js` | Finds where pi runs and reads its session record and replies. |
| `reader.js` | Reads the replies on pi's branch from a session file. |
| `blocks.js` | Splits a reply into blocks; finds a block's or selection's place in the reply. |
| `feedback.js` | Note rules and the message pi gets. |
| `deliver.js` | The checks before a send, `hc send`, and its errors. |
| `config.js` | How many replies the picker lists; reads the container list. |
| `test/` | Node tests. Not copied into the app by the install script. |
| `mod.json` | Popup size and the palette entry. |
