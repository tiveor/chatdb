import type { DatabaseDialect } from "../types.js";

export interface GuardOptions {
  /** Skip all checks (the caller accepts write access). Default: false */
  allowWrites?: boolean;
  /**
   * Dialect-specific lexing (MySQL comments and backslash escapes, Postgres dollar quotes and
   * nested comments, SQLite bracket identifiers). When omitted, every lexing is checked.
   */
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

// Side-effecting or resource-abusing functions that a read-only transaction does not stop,
// including functions that run a SQL string the checks never see (query_to_xml, ts_stat).
const BLOCKED_FUNCTIONS = [
  "pg_terminate_backend", "pg_cancel_backend", "pg_sleep\\w*", "pg_reload_conf",
  "pg_rotate_logfile", "pg_read_file", "pg_read_binary_file", "pg_ls_\\w+", "pg_stat_file",
  "lo_\\w+", "dblink\\w*", "set_config", "pg_advisory\\w*", "pg_notify", "nextval", "setval",
  "query_to_xml\\w*", "cursor_to_xml\\w*", "ts_stat", "pg_switch_wal", "pg_stat_reset\\w*",
  "pg_create_restore_point", "pg_logical_emit_message", "pg_create_\\w*replication_slot",
  "pg_drop_replication_slot", "pg_replication_origin_\\w+",
  "sleep", "benchmark", "load_file", "get_lock", "release_lock", "release_all_locks",
  "source_pos_wait", "master_pos_wait",
  "load_extension", "readfile", "writefile",
];
const FUNCTION_RE = new RegExp(`\\b(${BLOCKED_FUNCTIONS.join("|")})\\s*\\(`, "i");

// Optimizer hints that override the session timeout or settings. Hint bodies are exposed in
// mask mode, so these show up in the masked text.
const BLOCKED_HINTS = /\b(MAX_EXECUTION_TIME|SET_VAR|RESOURCE_GROUP)\s*\(/i;

// ---------------------------------------------------------------------------------------------
// Lexer
// ---------------------------------------------------------------------------------------------

type Flavor = "postgres" | "mysql" | "sqlite";

interface Lexing {
  flavor: Flavor;
  /**
   * Backslash escapes inside plain '...' strings: MySQL by default (off with NO_BACKSLASH_ESCAPES),
   * Postgres with standard_conforming_strings = off. Postgres E'...' strings always take them.
   */
  backslashEscapes: boolean;
}

const POSTGRES: Lexing = { flavor: "postgres", backslashEscapes: false };
const POSTGRES_BACKSLASH: Lexing = { flavor: "postgres", backslashEscapes: true };
const MYSQL: Lexing = { flavor: "mysql", backslashEscapes: true };
const MYSQL_NO_BACKSLASH: Lexing = { flavor: "mysql", backslashEscapes: false };
const SQLITE: Lexing = { flavor: "sqlite", backslashEscapes: false };

/** Every way the server might lex the query. validateSQL rejects if any of them rejects. */
function validationLexings(dialect?: DatabaseDialect): Lexing[] {
  switch (dialect) {
    case "postgresql":
      // The setting is per session and a role can change it, so check both readings.
      return [POSTGRES, POSTGRES_BACKSLASH];
    case "mysql":
      return [MYSQL, MYSQL_NO_BACKSLASH];
    case "sqlite":
      return [SQLITE];
    default:
      return [POSTGRES, POSTGRES_BACKSLASH, MYSQL, MYSQL_NO_BACKSLASH, SQLITE];
  }
}

/** The single lexing used to mask or rewrite SQL. Unknown dialects default to Postgres-style. */
function primaryLexing(dialect?: DatabaseDialect): Lexing {
  if (dialect === "mysql") return MYSQL;
  if (dialect === "sqlite") return SQLITE;
  return POSTGRES;
}

/**
 * - "mask": remove comments, blank string literals, keep identifier contents (for checks).
 * - "rewrite": remove plain comments only and keep everything else verbatim (for SQL sent to the DB).
 */
type ScanMode = "mask" | "rewrite";

interface ScanResult {
  text: string;
  /** Set when servers covered by this lexing could read the text in different ways. */
  ambiguity?: string;
  /** A string, identifier or comment ran to the end of the input. */
  unterminated: boolean;
  /**
   * A string, quoted identifier, dollar quote or block comment that never closes (a trailing
   * line comment without a newline is fine). Names the construct.
   */
  unterminatedToken?: string;
}

// Identifier characters in Postgres, MySQL and SQLite: letters, digits, _, $ and non-ASCII.
const IDENT_CHAR = /[A-Za-z0-9_$\u0080-￿]/;
function isIdentChar(ch: string | undefined): boolean {
  return ch !== undefined && IDENT_CHAR.test(ch);
}

function matchAt(re: RegExp, text: string, at: number): string | undefined {
  const sticky = new RegExp(re.source, "y");
  sticky.lastIndex = at;
  return sticky.exec(text)?.[0];
}

const EXECUTABLE_MARKER = /\/\*M?!\d*/;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/;

/**
 * Single-pass SQL lexer for one lexing. Each rule mirrors how the target server tokenizes, so
 * the checks see exactly the text the server will execute. When servers disagree, the guard
 * runs several lexings; when one server's own reading is uncertain, the scanner reports an
 * ambiguity. Lexing errs on the side of exposing text; hiding text is what enables bypasses.
 */
class Scanner {
  private out = "";
  private i = 0;
  private ambiguity: string | undefined;
  private unterminated = false;
  private unterminatedToken: string | undefined;
  /** Inside a MySQL executable comment: index of the first raw "*" + "/" after its marker. */
  private executableRawClose: number | null = null;

  constructor(
    private readonly sql: string,
    private readonly mode: ScanMode,
    private readonly lexing: Lexing,
  ) {}

  run(): ScanResult {
    while (this.i < this.sql.length) {
      if (
        this.closeExecutableComment() ||
        this.lineComment() ||
        this.blockComment() ||
        this.quoted() ||
        this.dollarQuoted() ||
        this.sqliteVariable()
      ) {
        continue;
      }
      this.out += this.sql[this.i++];
    }
    if (this.executableRawClose !== null) {
      this.unterminated = true;
      this.unterminatedToken ??= "block comment";
      if (this.executableRawClose !== -1) this.flag("Ambiguous MySQL executable comment.");
    }
    return {
      text: this.out,
      ambiguity: this.ambiguity,
      unterminated: this.unterminated,
      unterminatedToken: this.unterminatedToken,
    };
  }

  private flag(message: string): void {
    this.ambiguity ??= message;
  }

  /** Skip to the end of input for a construct that never closes. */
  private runToEnd(token: string): number {
    this.unterminated = true;
    this.unterminatedToken ??= token;
    return this.sql.length;
  }

  // Line comments. Postgres and SQLite: "--". MySQL: "#", and "--" only when followed by
  // whitespace, a control character or end of input ("2--1" is two minus signs). Postgres ends
  // the comment at \n or \r; MySQL and SQLite only at \n.
  private lineComment(): boolean {
    const { sql, i } = this;
    const { flavor } = this.lexing;
    let starts: boolean;
    if (sql.startsWith("--", i)) {
      const after = sql.charCodeAt(i + 2);
      starts = flavor !== "mysql" || Number.isNaN(after) || after <= 0x20 || after === 0x7f;
    } else {
      starts = flavor === "mysql" && sql[i] === "#";
    }
    if (!starts) return false;

    let j = i + 1;
    while (j < sql.length && sql[j] !== "\n" && !(flavor === "postgres" && sql[j] === "\r")) j++;
    if (j === sql.length) this.unterminated = true;
    this.out += " ";
    this.i = j;
    return true;
  }

  /** Index just past the block comment starting at `start`, or -1 if it never closes. */
  private commentEnd(start: number): number {
    const { sql } = this;
    if (this.lexing.flavor !== "postgres") {
      const end = sql.indexOf("*/", start + 2);
      return end === -1 ? -1 : end + 2;
    }
    // Postgres nests block comments: /* a /* b */ c */ is a single comment.
    let depth = 1;
    let j = start + 2;
    while (j < sql.length) {
      if (sql.startsWith("/*", j)) {
        depth++;
        j += 2;
      } else if (sql.startsWith("*/", j)) {
        depth--;
        j += 2;
        if (depth === 0) return j;
      } else {
        j++;
      }
    }
    return -1;
  }

  private blockComment(): boolean {
    const { sql, i } = this;
    if (!sql.startsWith("/*", i)) return false;

    if (this.lexing.flavor === "mysql") {
      // MySQL rejects nested comments inside an executable comment; whatever the server does,
      // its end is no longer the first "*/", so treat it as ambiguous.
      if (this.executableRawClose !== null) this.flag("Nested comments inside a MySQL executable comment are not allowed.");
      else {
        const marker = matchAt(EXECUTABLE_MARKER, sql, i);
        if (marker) return this.openExecutableComment(marker);
      }
    }
    if (sql[i + 2] === "+") return this.hintComment();

    const end = this.commentEnd(i);
    this.out += " ";
    this.i = end === -1 ? this.runToEnd("block comment") : end;
    return true;
  }

  // MySQL /*! ... */ and /*!80000 ... */ (and MariaDB /*M! ... */) run their body as SQL, so the
  // body is lexed as code and ends at the first "*/" outside a string. A server that skips the
  // body (version too new, or MySQL reading /*M!) ends it at the first raw "*/" instead. If a
  // string or comment in the body hides that "*/", the two readings differ: report ambiguity.
  private openExecutableComment(marker: string): boolean {
    const bodyStart = this.i + marker.length;
    this.executableRawClose = this.sql.indexOf("*/", bodyStart);
    this.out += this.mode === "rewrite" ? marker : " ";
    this.i = bodyStart;
    return true;
  }

  private closeExecutableComment(): boolean {
    if (this.executableRawClose === null || !this.sql.startsWith("*/", this.i)) return false;
    if (this.i !== this.executableRawClose) this.flag("Ambiguous MySQL executable comment.");
    this.executableRawClose = null;
    this.out += this.mode === "rewrite" ? "*/" : " ";
    this.i += 2;
    return true;
  }

  // Optimizer hints (/*+ ... */). MySQL and MariaDB parse them; Postgres (pg_hint_plan) reads
  // them from the comment. They are kept for the server, and in mask mode the body is exposed
  // so the checks can block hints like MAX_EXECUTION_TIME. MySQL's hint scanner may honor
  // quotes, so a quote that hides the closing "*/" is reported as ambiguous.
  private hintComment(): boolean {
    const { sql, i } = this;
    const end = this.commentEnd(i);
    const stop = end === -1 ? sql.length : end;
    const bodyEnd = end === -1 ? sql.length : end - 2;
    const body = sql.slice(i + 3, bodyEnd);

    if (this.lexing.flavor === "mysql") {
      const inner = new Scanner(body, "mask", this.lexing).run();
      if (inner.unterminated || inner.ambiguity) this.flag("Ambiguous optimizer hint.");
    }
    this.out += this.mode === "rewrite" ? sql.slice(i, stop) : ` ${body} `;
    if (end === -1) this.runToEnd("block comment");
    this.i = stop;
    return true;
  }

  // Quoted text.
  // - '...' is a string everywhere, with '' as an escaped quote. Backslash escapes apply in
  //   MySQL (unless NO_BACKSLASH_ESCAPES), in Postgres E'...' strings, and in all Postgres
  //   strings when standard_conforming_strings is off.
  // - "..." is a string in MySQL's default mode and an identifier elsewhere. ANSI_QUOTES mode
  //   (where MySQL reads "..." as an identifier) is not handled specially: without backslash
  //   escapes, both readings end at the same quote, and that lexing is always checked.
  // - `...` is an identifier in MySQL and SQLite (Postgres treats ` as an operator character).
  // - [...] is an identifier in SQLite and has no escapes.
  // Identifier contents stay visible in mask mode so "pg_sleep"(1) is still caught.
  private quoted(): boolean {
    const { sql, i } = this;
    const { flavor } = this.lexing;
    const c = sql[i];
    if (c === "[") return flavor === "sqlite" && this.bracketIdentifier();
    if (c !== "'" && c !== '"' && c !== "`") return false;
    if (c === "`" && flavor === "postgres") return false;

    const isString = c === "'" || (c === '"' && flavor === "mysql");
    const backslash =
      isString && (this.lexing.backslashEscapes || (flavor === "postgres" && this.isEscapeStringPrefix()));

    let j = i + 1;
    let closed = false;
    while (j < sql.length) {
      const ch = sql[j];
      if (backslash && ch === "\\") {
        j += 2;
        continue;
      }
      if (ch === c) {
        if (sql[j + 1] === c) {
          j += 2;
          continue;
        }
        closed = true;
        break;
      }
      j++;
    }
    const stop = closed ? j + 1 : this.runToEnd(isString ? "string literal" : "quoted identifier");
    const contents = sql.slice(i + 1, closed ? j : sql.length);

    if (this.mode === "rewrite") {
      this.out += sql.slice(i, stop);
    } else if (isString && !(c === '"' && /^\s*\(/.test(sql.slice(stop, stop + 64)))) {
      this.out += "''";
    } else {
      // Identifiers, and MySQL "name"(...) which ANSI_QUOTES would read as a function call.
      this.out += " " + contents.split(c + c).join(c) + " ";
    }
    this.i = stop;
    return true;
  }

  // Postgres E'...' (or e'...') strings take backslash escapes. The E must stand alone:
  // in name'...' the E belongs to an identifier.
  private isEscapeStringPrefix(): boolean {
    const { sql, i } = this;
    return (sql[i - 1] === "E" || sql[i - 1] === "e") && !isIdentChar(sql[i - 2]);
  }

  private bracketIdentifier(): boolean {
    const { sql, i } = this;
    const end = sql.indexOf("]", i + 1);
    const stop = end === -1 ? this.runToEnd("bracket identifier") : end + 1;
    this.out += this.mode === "rewrite" ? sql.slice(i, stop) : " " + sql.slice(i + 1, end === -1 ? stop : end) + " ";
    this.i = stop;
    return true;
  }

  // Postgres dollar quotes ($$...$$, $tag$...$tag$). A "$" that continues an identifier
  // (a$$ is a valid name) or a $1 parameter does not start one.
  private dollarQuoted(): boolean {
    const { sql, i } = this;
    if (this.lexing.flavor !== "postgres" || sql[i] !== "$" || isIdentChar(sql[i - 1])) return false;
    const tag = matchAt(DOLLAR_TAG, sql, i);
    if (!tag) return false;
    const end = sql.indexOf(tag, i + tag.length);
    const stop = end === -1 ? this.runToEnd("dollar-quoted string") : end + tag.length;
    this.out += this.mode === "rewrite" ? sql.slice(i, stop) : "''";
    this.i = stop;
    return true;
  }

  // SQLite parameters ($name, @name, :name, #name). A TCL-style suffix as in $a(...) runs to the
  // next whitespace or ")", so a quote inside it does not start a string. Kept verbatim.
  private sqliteVariable(): boolean {
    const { sql, i } = this;
    if (this.lexing.flavor !== "sqlite" || !"$@:#".includes(sql[i])) return false;
    let j = i + 1;
    let nameLength = 0;
    while (j < sql.length) {
      const ch = sql[j];
      if (isIdentChar(ch)) {
        nameLength++;
        j++;
      } else if (ch === "(" && nameLength > 0) {
        j++;
        while (j < sql.length && !/[\t\n\v\f\r ]/.test(sql[j]) && sql[j] !== ")") j++;
        if (sql[j] === ")") j++;
        break;
      } else if (ch === ":" && sql[j + 1] === ":") {
        j += 2;
      } else {
        break;
      }
    }
    if (j === i + 1) return false;
    this.out += sql.slice(i, j);
    this.i = j;
    return true;
  }
}

function scan(sql: string, mode: ScanMode, lexing: Lexing): ScanResult {
  return new Scanner(sql, mode, lexing).run();
}

/** SQL with comments removed and string literals blanked, for safety checks. */
export function maskSql(sql: string, dialect?: DatabaseDialect): string {
  return scan(sql, "mask", primaryLexing(dialect)).text;
}

/** SQL with plain comments removed; strings, optimizer hints and executable comments kept verbatim. */
export function stripComments(sql: string, dialect?: DatabaseDialect): string {
  return scan(sql, "rewrite", primaryLexing(dialect)).text;
}

const unterminatedError = (token: string) => `Unterminated ${token}.`;

/**
 * Checks one lexing of the statement; returns the error message, if any. An unterminated token
 * is rejected only when `strict` is set: under a secondary lexing it usually means that reading
 * is not the server's (Postgres 'C:\' is a closed string unless backslash escapes are on).
 */
function checkLexing(sql: string, lexing: Lexing, strict: boolean): string | undefined {
  const { text, ambiguity, unterminatedToken } = scan(sql, "mask", lexing);
  if (ambiguity) return ambiguity;
  if (strict && unterminatedToken) return unterminatedError(unterminatedToken);

  const masked = text.trim().replace(/;\s*$/, "").trim();
  // Leading parentheses are allowed: (SELECT ...) UNION (SELECT ...)
  if (!/^(SELECT|WITH)\b/i.test(masked.replace(/^[\s(]+/, ""))) {
    return "Only SELECT queries are allowed.";
  }
  if (masked.includes(";")) return "Multiple statements are not allowed.";

  const upper = masked.toUpperCase();
  for (const [re, label] of BLOCKED_PHRASES) {
    if (re.test(upper)) return `${label} is not allowed in read-only queries.`;
  }
  for (const keyword of BLOCKED_KEYWORDS) {
    if (new RegExp(`\\b${keyword}\\b`).test(upper)) return `${keyword} operations are not allowed.`;
  }
  const fn = FUNCTION_RE.exec(masked);
  if (fn) return `Function ${fn[1]}() is not allowed.`;
  const hint = BLOCKED_HINTS.exec(masked);
  if (hint) return `Optimizer hint ${hint[1]} is not allowed.`;
  return undefined;
}

export function validateSQL(
  sql: string,
  options: GuardOptions = {},
): { valid: boolean; error?: string } {
  if (options.allowWrites) return { valid: true };
  // MySQL ends a # comment at a NUL byte and keeps lexing; no lexing here models that.
  if (sql.includes("\0")) return { valid: false, error: "NUL characters are not allowed in queries." };

  // With a known dialect, the primary lexing is the server's default configuration: a token it
  // leaves open is a malformed query. With no dialect there is no primary reading, so reject only
  // when every lexing leaves a token open.
  const lexings = validationLexings(options.dialect);
  if (!options.dialect) {
    const tokens = lexings.map((l) => scan(sql, "mask", l).unterminatedToken);
    if (tokens.every(Boolean)) return { valid: false, error: unterminatedError(tokens[0]!) };
  }
  const primary = options.dialect ? primaryLexing(options.dialect) : undefined;
  for (const lexing of lexings) {
    const error = checkLexing(sql, lexing, lexing === primary);
    if (error) return { valid: false, error };
  }
  return { valid: true };
}

const TRAILING_LIMIT = /\bLIMIT\s+(\d+)(?:\s*,\s*(\d+))?(\s+OFFSET\s+\d+)?\s*$/i;
const TRAILING_LIMIT_ALL = /\bLIMIT\s+ALL(\s+OFFSET\s+\d+)?\s*$/i;
const TRAILING_FETCH = /\bFETCH\s+(FIRST|NEXT)(?:\s+(\d+))?\s+(ROWS?)\s+ONLY\s*$/i;

/**
 * Make sure the statement returns at most maxRows rows.
 * Only a top-level trailing LIMIT or FETCH FIRST counts; larger limits are lowered to maxRows.
 */
export function ensureLimit(sql: string, maxRows = 1000, dialect?: DatabaseDialect): string {
  const body = stripComments(sql, dialect).trim().replace(/;\s*$/, "").trim();

  const fetch = TRAILING_FETCH.exec(body);
  if (fetch) {
    // FETCH FIRST ROW ONLY (no count) means one row.
    if (fetch[2] === undefined || Number(fetch[2]) <= maxRows) return body;
    return `${body.slice(0, fetch.index)}FETCH ${fetch[1]} ${maxRows} ${fetch[3]} ONLY`;
  }

  const all = TRAILING_LIMIT_ALL.exec(body);
  if (all) return `${body.slice(0, all.index)}LIMIT ${maxRows}${all[1] ?? ""}`;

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

export interface PrepareOptions extends GuardOptions {
  /** Row cap enforced with a trailing LIMIT or FETCH FIRST. */
  maxRows: number;
}

/**
 * Validate a query, cap its rows, and validate the rewritten SQL that will actually be sent.
 * ensureLimit rewrites the text (comments removed, LIMIT added or lowered) with one lexing, so
 * its output is checked again with every lexing before it reaches the database.
 */
export function prepareReadOnlySql(
  sql: string,
  options: PrepareOptions,
): { ok: true; sql: string } | { ok: false; error: string } {
  const { maxRows, ...guard } = options;
  const input = validateSQL(sql, guard);
  if (!input.valid) return { ok: false, error: input.error ?? "Query rejected." };

  const limited = ensureLimit(sql, maxRows, guard.dialect);
  const output = validateSQL(limited, guard);
  if (!output.valid) {
    return { ok: false, error: `The rewritten query was rejected: ${output.error ?? "unknown reason"}` };
  }
  return { ok: true, sql: limited };
}
