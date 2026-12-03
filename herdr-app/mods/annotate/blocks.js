// Split a Markdown reply into blocks a person can mark one by one: paragraphs,
// headings, each list item (nested ones too, so each option of a question is
// its own block), a fenced code block, a table, a block quote.
//
// Each block: { text, indent, kind, rows }. `text` is Markdown that renders on its
// own; list items lose their leading indent, and `indent` (nesting depth) says how
// far to shift the block instead. `rows` has one { line, cut } per line of `text`:
// the reply line it came from (0-based) and how many leading characters were cut.
// sourceSpan() uses them to quote the reply verbatim, with its line numbers.

const FENCE = /^\s*(```|~~~)/;
const HEADING = /^#{1,6}\s/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+/;
const TABLE = /^\s*\|/;
const QUOTE = /^\s*>/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;

const lead = (line) => line.match(/^\s*/)[0].length;

export function splitBlocks(markdown) {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let cur = null; // { lines, rows, indent, kind, itemIndent, blank }
  const push = (text, rows, indent, kind) => {
    text = text.join("\n").replace(/\s+$/, "");
    if (text.trim()) blocks.push({ text, indent, kind, rows: rows.slice(0, text.split("\n").length) });
  };
  const flush = () => {
    if (cur) push(cur.lines, cur.rows, cur.indent, cur.kind);
    cur = null;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    if (FENCE.test(line)) {
      flush();
      const fence = line.match(FENCE)[1];
      const first = i;
      const body = [line];
      while (++i < lines.length) {
        body.push(lines[i]);
        if (lines[i].trim().startsWith(fence)) break;
      }
      const least = Math.min(...body.filter((l) => l.trim()).map(lead));
      const cuts = body.map((l) => Math.min(least, lead(l)));
      push(body.map((l, k) => l.slice(cuts[k])), body.map((_, k) => ({ line: first + k, cut: cuts[k] })), 0, "code");
      continue;
    }
    if (!line.trim()) { if (cur?.kind !== "item") flush(); else cur.blank = true; continue; }
    if (HEADING.test(line) || RULE.test(line)) {
      flush();
      push([line.trim()], [{ line: i, cut: lead(line) }], 0, HEADING.test(line) ? "heading" : "rule");
      continue;
    }
    const item = line.match(ITEM);
    if (item) {
      flush();
      const spaces = item[1].replace(/\t/g, "    ").length;
      cur = {
        lines: [line.slice(item[1].length)], rows: [{ line: i, cut: item[1].length }],
        indent: Math.floor(spaces / 2), kind: "item", itemIndent: spaces, blank: false,
      };
      continue;
    }
    if (cur?.kind === "item") {
      // Right after the item a line continues it. After a blank line it
      // continues it only when indented past the item's marker.
      if (!cur.blank || lead(line) > cur.itemIndent) {
        // Blank lines inside the item are kept one for one, so rows stay in step.
        for (let b = cur.rows.at(-1).line + 1; b < i; b++) { cur.lines.push(""); cur.rows.push({ line: b, cut: 0 }); }
        cur.blank = false;
        const cut = Math.min(lead(line), cur.itemIndent);
        cur.lines.push(line.slice(cut));
        cur.rows.push({ line: i, cut });
        continue;
      }
      flush();
    }
    const kind = TABLE.test(line) ? "table" : QUOTE.test(line) ? "quote" : "para";
    if (cur && cur.kind !== kind) flush();
    if (!cur) cur = { lines: [], rows: [], indent: 0, kind };
    cur.lines.push(line);
    cur.rows.push({ line: i, cut: 0 });
  }
  flush();
  return blocks;
}

/**
 * Where a block, or a range of it, sits in the reply: `quote` is the reply's own
 * text there (Markdown and all), `first`/`last` its 1-based lines, `start` its
 * offset for ordering. `range` is { start, end } in the block's `text` (UTF-16,
 * like a TextView selection), or null for the whole block.
 */
export function sourceSpan(reply, block, range) {
  const src = reply.replace(/\r\n?/g, "\n");
  const starts = [0];
  for (let k = 0; k < src.length; k++) if (src[k] === "\n") starts.push(k + 1);
  const lines = block.text.split("\n");
  const at = (offset) => {
    let row = 0;
    while (row < lines.length - 1 && offset > lines[row].length) { offset -= lines[row].length + 1; row++; }
    const r = block.rows[row];
    return { pos: starts[r.line] + r.cut + Math.min(offset, lines[row].length), line: r.line + 1 };
  };
  const from = range ? range.start : 0;
  const to = range ? range.end : block.text.length;
  const a = at(from), b = at(to);
  // As Herdr Annotate's line_span: the last line is the line of the last character.
  const last = to > from ? at(to - 1).line : a.line;
  return { start: a.pos, first: a.line, last, quote: src.slice(a.pos, b.pos) };
}

/** Plain text of a block for a quote: Markdown markers removed. */
export function plain(text) {
  return text
    .replace(/^(\s*)([-*+]|\d{1,9}[.)])\s+/gm, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .split("\n").map((l) => l.trim()).join("\n")
    .trim();
}
