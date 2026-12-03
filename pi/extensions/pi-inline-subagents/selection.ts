// Row selection in the sub-agent list below the editor, as a pure function so it
// can be tested without pi. index.ts turns the raw terminal input into a ListKey
// and applies the result.

export type ListKey = "down" | "up" | "enter" | "x" | "escape" | "other";

export interface SelectionResult {
  /** The selected row after the key, or undefined when the editor has the keys again. */
  selected: number | undefined;
  /** What to do with the row at `index`: open its view, or stop (running) / hide (finished) it. */
  action?: "open" | "stop";
  index?: number;
  /** True when the key must not reach pi's editor. */
  consume: boolean;
}

/**
 * @param selected  current selection, undefined when nothing is selected
 * @param rows      number of rows in the list
 * @param key       the key pressed
 * @param canSelect true when the main editor is focused and empty, and no overlay,
 *                  dialog or autocomplete is open. Only checked to start a selection.
 */
export function selectKey(selected: number | undefined, rows: number, key: ListKey, canSelect: boolean): SelectionResult {
  if (selected === undefined) {
    if (rows > 0 && key === "down" && canSelect) return { selected: 0, consume: true };
    return { selected: undefined, consume: false };
  }
  if (rows === 0) return { selected: undefined, consume: false };

  const index = Math.min(selected, rows - 1);
  switch (key) {
    case "down":
      return { selected: Math.min(index + 1, rows - 1), consume: true };
    case "up":
      // Up from the first row goes back to the editor.
      return { selected: index === 0 ? undefined : index - 1, consume: true };
    case "enter":
      return { selected: undefined, action: "open", index, consume: true };
    case "x":
      return { selected: index, action: "stop", index, consume: true };
    case "escape":
      return { selected: undefined, consume: true };
    default:
      // Any other key goes back to the editor, so typing just works.
      return { selected: undefined, consume: false };
  }
}
