// The model-visible text for a successful edit: the edit summary followed by
// the diff pi already computed for the TUI. No pi imports, so it is testable
// with `node --test`.

export const DIFF_CHAR_LIMIT = 3_000;
export const CUT_NOTE = "\n[... diff cut; read the file to see the rest]";

export function clipDiff(diff: string): string {
	return diff.length > DIFF_CHAR_LIMIT ? `${diff.slice(0, DIFF_CHAR_LIMIT)}${CUT_NOTE}` : diff;
}

export function editResultText(path: string, editCount: number, diff: string): string {
	const replacementWord = editCount === 1 ? "replacement" : "replacements";
	return `Edited ${path} (${editCount} ${replacementWord}). Changed lines (- old, + new):\n${clipDiff(diff)}`;
}
