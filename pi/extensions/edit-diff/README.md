# edit-diff

Shows the model the diff of an edit, not just `Successfully replaced N block(s) in <path>.`

pi's built-in `edit` tool computes a line-numbered diff for the TUI
(`details.diff`), but its result text only says the edit succeeded. This
extension rewrites that first text block in the `tool_result` hook:

```
Edited <path> (<n> replacement(s)). Changed lines (- old, + new):
<diff>
```

The edit tool, plan mode and the permission system are untouched: nothing is
registered or replaced. A diff over the limit (`DIFF_CHAR_LIMIT`) is cut with a
note to read the file for the rest. Failed edits, missing or empty diffs, and
other tools leave the result unchanged.

The "What changes, and why" table in Oppi's README
(https://github.com/huggingface/oppi#what-changes-and-why) gives Oppi's figures:
re-reads after 15-27% of edits with a bare success message, versus 9-12% when
the result includes a diff. Those are Oppi's leaderboard figures, not ours.

## Tests

```
node --test pi/extensions/edit-diff/*.test.ts
```
