export interface FormatOptions {
  /** Max characters per cell before truncating with an ellipsis. Default: 200 */
  maxCellChars?: number;
  /** Max UTF-8 bytes of the whole table. Default: 40000 */
  maxBytes?: number;
}

export interface FormattedRows {
  text: string;
  shownRows: number;
  truncated: boolean;
}

function formatCell(value: unknown, maxChars: number): string {
  let s: string;
  if (value === null || value === undefined) s = "NULL";
  else if (value instanceof Date) s = value.toISOString();
  else if (value instanceof Uint8Array) s = `<${value.byteLength} bytes>`;
  else if (typeof value === "bigint") s = value.toString();
  else if (typeof value === "object") s = JSON.stringify(value, (_k, v) => (typeof v === "bigint" ? v.toString() : v));
  else s = String(value);
  s = s.replace(/\r?\n/g, " ").replace(/\|/g, "\\|");
  return s.length > maxChars ? `${s.slice(0, maxChars)}…` : s;
}

/** Render rows as a markdown table that fits a byte budget (for LLM context windows). */
export function formatRows(
  columns: string[],
  rows: Record<string, unknown>[],
  options: FormatOptions = {},
): FormattedRows {
  const maxChars = options.maxCellChars ?? 200;
  const maxBytes = options.maxBytes ?? 40_000;
  const header = `| ${columns.map((c) => formatCell(c, maxChars)).join(" | ")} |`;
  const divider = `| ${columns.map(() => "---").join(" | ")} |`;
  if (rows.length === 0) return { text: `${header}\n${divider}\n(no rows)`, shownRows: 0, truncated: false };

  const lines = [header, divider];
  let bytes = Buffer.byteLength(header) + 1 + Buffer.byteLength(divider);
  let shown = 0;
  for (const row of rows) {
    const line = `| ${columns.map((c) => formatCell(row[c], maxChars)).join(" | ")} |`;
    const cost = 1 + Buffer.byteLength(line);
    if (bytes + cost > maxBytes) break;
    lines.push(line);
    bytes += cost;
    shown++;
  }
  return { text: lines.join("\n"), shownRows: shown, truncated: shown < rows.length };
}
