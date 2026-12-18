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
registered or replaced. A diff over 3,000 characters is cut with a note to read
the file for the rest. Failed edits, missing or empty diffs, and other tools
leave the result unchanged.

Oppi (https://github.com/huggingface/oppi) reports re-reads after 15-27% of
edits with a bare success message, versus 9-12% when the result includes a diff.

## Load it

The root package lists this extension. In `settings.json` either load the whole
package or filter to it:

```json
{
  "packages": [
    {
      "source": "git:github.com/notsonormal/agent-extensions@<tag>",
      "extensions": ["pi/extensions/edit-diff/index.ts"]
    }
  ]
}
```

## Tests

```
node --test pi/extensions/edit-diff/format.test.ts
```
