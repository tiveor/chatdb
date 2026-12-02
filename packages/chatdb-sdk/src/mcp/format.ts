export interface FormatOptions {
  /** Max characters per cell before truncating with an ellipsis. Default: 200 */
  maxCellChars?: number;
  /** Max UTF-8 bytes of the whole table, including the header and notes. Default: 40000 */
  maxBytes?: number;
}

export interface FormattedRows {
  text: string;
  shownRows: number;
  /** True when rows were left out because they did not fit in maxBytes. */
  truncated: boolean;
  /** Columns left out of the table because the header alone would not fit in maxBytes. */
  omittedColumns: number;
}

/** Plain text for a cell: newlines flattened, then cut to maxChars. Not yet escaped. */
function cellText(value: unknown, maxChars: number): string {
  let s: string;
  if (value === null || value === undefined) s = "NULL";
  else if (value instanceof Date) s = value.toISOString();
  else if (value instanceof Uint8Array) s = `<${value.byteLength} bytes>`;
  else if (typeof value === "bigint") s = value.toString();
  else if (typeof value === "object") s = JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  else s = String(value);
  // \r\n, a lone \r and \n all end a table row.
  s = s.replace(/\r\n|\r|\n/g, " ");
  return s.length > maxChars ? `${s.slice(0, maxChars)}…` : s;
}

// Backslashes first: escaping only pipes turns a cell holding "\|" into "\\|", which markdown
// reads as an escaped backslash followed by a real column separator.
const escapeCell = (s: string) => s.replace(/\\/g, "\\\\").replace(/\|/g, "\\|");

function formatCell(value: unknown, maxChars: number): string {
  return escapeCell(cellText(value, maxChars));
}

const bytes = (s: string) => Buffer.byteLength(s);
const row = (cells: string[]) => `| ${cells.join(" | ")} |`;

/** Room kept for the omitted-columns note. */
const NOTE_RESERVE = 120;

/**
 * Number of leading columns whose header line, newline and divider line fit in `budget` bytes.
 * At least one column is always kept.
 */
function fitColumns(columns: string[], maxChars: number, budget: number): number {
  // "| a | b |" is 4 + cells + 3 per separator; the divider is the same with "---" cells.
  let cells = 0;
  let count = 0;
  for (const c of columns) {
    const k = count + 1;
    const nextCells = cells + bytes(formatCell(c, maxChars));
    const total = 4 + nextCells + 3 * (k - 1) + 1 + 4 + 3 * k + 3 * (k - 1);
    if (count > 0 && total > budget) break;
    cells = nextCells;
    count = k;
  }
  return count;
}

/** Render rows as a markdown table that fits a byte budget (for LLM context windows). */
export function formatRows(
  columns: string[],
  rows: Record<string, unknown>[],
  options: FormatOptions = {},
): FormattedRows {
  const maxChars = options.maxCellChars ?? 200;
  const maxBytes = options.maxBytes ?? 40_000;

  // The header and divider get at most half the budget, so rows keep the other half.
  let shownColumns = fitColumns(columns, maxChars, Math.floor(maxBytes / 2));
  if (shownColumns < columns.length) {
    shownColumns = fitColumns(columns, maxChars, Math.floor(maxBytes / 2) - NOTE_RESERVE);
  }
  const cols = columns.slice(0, shownColumns);
  const omittedColumns = columns.length - shownColumns;
  const note = omittedColumns
    ? `\n(${omittedColumns} more column(s) not shown: the header alone exceeds the response budget. Select fewer columns.)`
    : "";

  const header = row(cols.map((c) => formatCell(c, maxChars)));
  const divider = row(cols.map(() => "---"));
  const lines = [header, divider];
  let used = bytes(header) + 1 + bytes(divider) + bytes(note);

  if (rows.length === 0) {
    return { text: `${header}\n${divider}\n(no rows)${note}`, shownRows: 0, truncated: false, omittedColumns };
  }

  let shown = 0;
  for (const r of rows) {
    const line = row(cols.map((c) => formatCell(r[c], maxChars)));
    const cost = 1 + bytes(line);
    if (used + cost > maxBytes) break;
    lines.push(line);
    used += cost;
    shown++;
  }
  return { text: lines.join("\n") + note, shownRows: shown, truncated: shown < rows.length, omittedColumns };
}

/** Cut text to at most maxBytes UTF-8 bytes, ending with `suffix` when something was cut. */
export function clipText(text: string, maxBytes: number, suffix = "\n…(truncated)"): string {
  if (bytes(text) <= maxBytes) return text;
  const room = Math.max(0, maxBytes - bytes(suffix));
  // Buffer slicing may split a multi-byte character; drop the partial one.
  const cut = Buffer.from(text).subarray(0, room).toString("utf8").replace(/�$/, "");
  return cut + suffix;
}
