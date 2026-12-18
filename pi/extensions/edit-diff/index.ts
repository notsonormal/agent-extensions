// edit-diff: show the model the diff of an edit, not only "success".
//
// Pi's edit tool returns `Successfully replaced N block(s) in <path>.` as the
// text the model sees, while `details.diff` already carries the line-numbered
// diff for the TUI. The `tool_result` hook rewrites that first text block to
// include the diff. Pi's edit tool, plan mode and permissions stay unchanged:
// nothing is registered or replaced here.
//
// The "What changes, and why" table in Oppi's README
// (https://github.com/huggingface/oppi#what-changes-and-why) gives Oppi's
// leaderboard figures: re-reads after 15-27% of edits with a bare success
// message, versus 9-12% with a diff.
//
// The diff is cut at 3,000 characters with a note to read the file for the
// rest. A failed edit, a missing or empty diff, or a non-edit tool leaves the
// result unchanged. Other content blocks stay in place.

import { isEditToolResult, type ExtensionAPI, type ToolResultEvent, type ToolResultEventResult } from "@earendil-works/pi-coding-agent";
import { editResultText } from "./format.ts";

export function rewriteEditResult(event: ToolResultEvent): ToolResultEventResult | undefined {
	if (!isEditToolResult(event) || event.isError) return undefined;
	const diff = event.details?.diff;
	if (!diff) return undefined;
	const index = event.content.findIndex((block) => block.type === "text");
	if (index === -1) return undefined;
	const path = String(event.input.path ?? "");
	const editCount = Array.isArray(event.input.edits) ? event.input.edits.length : 1;
	const content = [...event.content];
	content[index] = { type: "text", text: editResultText(path, editCount, diff) };
	return { content };
}

export default function editDiff(pi: ExtensionAPI): void {
	pi.on("tool_result", (event) => rewriteEditResult(event));
}
