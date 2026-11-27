import type { DatabaseDialect } from "../types.js";

export interface GuardOptions {
  /** Skip all checks (the caller accepts write access). Default: false */
  allowWrites?: boolean;
  /** Dialect-specific lexing (MySQL backslash escapes, Postgres dollar quotes). */
  dialect?: DatabaseDialect;
}

const BLOCKED_KEYWORDS = [
  "INSERT", "UPDATE", "DELETE", "DROP", "ALTER", "TRUNCATE",
  "CREATE", "GRANT", "REVOKE", "EXEC", "EXECUTE", "COPY",
  "INTO", "MERGE",
];

// Checked before single keywords so the error names the real problem.
const BLOCKED_PHRASES: Array<[RegExp, string]> = [
  [/\bFOR\s+(?:NO\s+KEY\s+)?UPDATE\b/, "FOR UPDATE"],
  [/\bFOR\s+(?:KEY\s+)?SHARE\b/, "FOR SHARE"],
  [/\bLOCK\s+IN\s+SHARE\s+MODE\b/, "LOCK IN SHARE MODE"],
];

// Side-effecting or resource-abusing functions that a read-only transaction does not stop.
const BLOCKED_FUNCTIONS = [
  "pg_terminate_backend", "pg_cancel_backend", "pg_sleep\\w*", "pg_reload_conf",
  "pg_rotate_logfile", "pg_read_file", "pg_read_binary_file", "pg_ls_\\w+", "pg_stat_file",
  "lo_\\w+", "dblink\\w*", "set_config", "pg_advisory\\w*", "pg_notify", "nextval", "setval",
  "sleep", "benchmark", "load_file", "get_lock", "release_lock", "release_all_locks",
  "load_extension", "readfile", "writefile",
];
const FUNCTION_RE = new RegExp(`\\b(${BLOCKED_FUNCTIONS.join("|")})\\s*\\(`, "i");

type ScanMode = "mask" | "rewrite";

/**
 * Single-pass SQL lexer.
 * - "mask": remove comments, blank string literals, keep identifier contents (for checks).
 * - "rewrite": remove plain comments only and keep everything else verbatim (for SQL sent to the DB).
 * Lexing errs on the side of exposing text to the checks; hiding text is what enables bypasses.
 */
function scan(sql: string, mode: ScanMode, dialect?: DatabaseDialect): string {
  const backslashEscapes = dialect === "mysql";
  const dollarQuotes = dialect !== "mysql" && dialect !== "sqlite";
  const n = sql.length;
  let out = "";
  let i = 0;

  while (i < n) {
    const c = sql[i];
    const next = sql[i + 1];

    if (c === "-" && next === "-") {
      const end = sql.indexOf("\n", i);
      i = end === -1 ? n : end;
      out += " ";
      continue;
    }

    if (c === "/" && next === "*") {
      const end = sql.indexOf("*/", i + 2);
      const stop = end === -1 ? n : end + 2;
      const marker = sql[i + 2];
      if (marker === "!" || marker === "+") {
        if (mode === "rewrite") {
          out += sql.slice(i, stop);
        } else if (marker === "!") {
          // MySQL executes the body of /*! ... */, so the checks must see it.
          out += " " + scan(sql.slice(i + 3, end === -1 ? n : end), mode, dialect) + " ";
        } else {
          out += " ";
        }
      } else {
        out += " ";
      }
      i = stop;
      continue;
    }

    if (c === "'" || c === '"' || c === "`") {
      let j = i + 1;
      while (j < n) {
        const ch = sql[j];
        if (backslashEscapes && ch === "\\" && c !== "`") {
          j += 2;
          continue;
        }
        if (ch === c) {
          if (sql[j + 1] === c) {
            j += 2;
            continue;
          }
          break;
        }
        j++;
      }
      const stop = Math.min(j + 1, n);
      if (mode === "rewrite") {
        out += sql.slice(i, stop);
      } else if (c === "'") {
        out += "''";
      } else {
        // Identifiers: keep the name visible so "pg_sleep"(1) is still caught.
        out += " " + sql.slice(i + 1, j).split(c + c).join(c) + " ";
      }
      i = stop;
      continue;
    }

    if (c === "$" && dollarQuotes && !/[A-Za-z0-9_]/.test(sql[i - 1] ?? "")) {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        const stop = end === -1 ? n : end + tag.length;
        out += mode === "rewrite" ? sql.slice(i, stop) : "''";
        i = stop;
        continue;
      }
    }

    out += c;
    i++;
  }
  return out;
}

/** SQL with comments removed and string literals blanked, for safety checks. */
export function maskSql(sql: string, dialect?: DatabaseDialect): string {
  return scan(sql, "mask", dialect);
}

/** SQL with plain comments removed; strings and optimizer hints kept verbatim. */
export function stripComments(sql: string, dialect?: DatabaseDialect): string {
  return scan(sql, "rewrite", dialect);
}

export function validateSQL(
  sql: string,
  options: GuardOptions = {},
): { valid: boolean; error?: string } {
  if (options.allowWrites) return { valid: true };

  const masked = maskSql(sql, options.dialect).trim().replace(/;\s*$/, "").trim();

  if (!/^(SELECT|WITH)\b/i.test(masked)) {
    return { valid: false, error: "Only SELECT queries are allowed." };
  }
  if (masked.includes(";")) {
    return { valid: false, error: "Multiple statements are not allowed." };
  }

  const upper = masked.toUpperCase();
  for (const [re, label] of BLOCKED_PHRASES) {
    if (re.test(upper)) return { valid: false, error: `${label} is not allowed in read-only queries.` };
  }
  for (const keyword of BLOCKED_KEYWORDS) {
    if (new RegExp(`\\b${keyword}\\b`).test(upper)) {
      return { valid: false, error: `${keyword} operations are not allowed.` };
    }
  }
  const fn = FUNCTION_RE.exec(masked);
  if (fn) return { valid: false, error: `Function ${fn[1]}() is not allowed.` };

  return { valid: true };
}

const TRAILING_LIMIT = /\bLIMIT\s+(\d+)(?:\s*,\s*(\d+))?(\s+OFFSET\s+\d+)?\s*$/i;

/**
 * Make sure the statement returns at most maxRows rows.
 * Only a top-level trailing LIMIT counts; larger limits are lowered to maxRows.
 */
export function ensureLimit(sql: string, maxRows = 1000, dialect?: DatabaseDialect): string {
  const body = stripComments(sql, dialect).trim().replace(/;\s*$/, "").trim();
  const m = TRAILING_LIMIT.exec(body);
  if (!m) return `${body} LIMIT ${maxRows}`;

  if (m[2] !== undefined) {
    // MySQL form: LIMIT offset, count
    if (Number(m[2]) <= maxRows) return body;
    return `${body.slice(0, m.index)}LIMIT ${m[1]}, ${maxRows}`;
  }
  if (Number(m[1]) <= maxRows) return body;
  return `${body.slice(0, m.index)}LIMIT ${maxRows}${m[3] ?? ""}`;
}
