# Phase 1 — MCP Server + OSS Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `@tiveor/chatdb@0.2.0` with a zero-config, read-only MCP server (`npx -y @tiveor/chatdb mcp --demo`), database-enforced read-only execution everywhere, a bundled demo database, CI/release automation and open-source docs.

**Architecture:** Every change lives in `packages/chatdb-sdk`. Safety has two layers. The first is a hardened text guard (`guard/sql-guard.ts`) that scans the SQL while ignoring comments and quoted text. The second is that each adapter's `execute()` runs inside a read-only transaction with a timeout. A new `mcp/` module builds an `McpServer` directly on top of a `DatabaseAdapter`, without the LLM. A `demo/` module generates a seeded SQLite store. SQLite falls back to Node's built-in `node:sqlite` so that `npx` works without native builds.

**Tech Stack:** TypeScript, tsup, vitest 2, `@modelcontextprotocol/sdk` 1.32.x, zod 4, pg, mysql2, better-sqlite3 / `node:sqlite`, pnpm 12 workspaces, GitHub Actions, Changesets.

**Spec:** `docs/superpowers/specs/2026-11-27-phase1-mcp-oss-foundation-design.md`

**Conventions:** Branch `feat/mcp-oss-foundation` (already created). Use Conventional Commits. No AI attribution in commits. All code comments in English. Run all commands from `packages/chatdb-sdk` unless stated otherwise. Baseline: 256 tests pass, and `pnpm lint` (`tsc --noEmit`) is clean.

---

## File map

| File | Status | Responsibility |
|---|---|---|
| `pnpm-workspace.yaml`, `package.json`, `.gitignore` | modify | pnpm 12 build approvals, root scripts, ignore coverage |
| `packages/chatdb-sdk/package.json` | modify | deps, engines, `./mcp` export |
| `packages/chatdb-sdk/tsup.config.ts` | modify | `mcp/index` entry, version define |
| `src/version.ts` | create | `VERSION` constant injected at build time |
| `src/guard/sql-guard.ts` | rewrite | SQL scanner (`maskSql`, `stripComments`), `validateSQL`, `ensureLimit` |
| `src/db/types.ts` | modify | `ExecuteOptions`, `TableDescription`, new adapter methods |
| `src/db/base.ts` | modify | `quoteIdent`, `resolveTableName`, default `estimateRowCounts` |
| `src/db/postgres.ts` | modify | read-only transaction, `describeTable`, `estimateRowCounts` |
| `src/db/mysql.ts` | modify | read-only transaction on a dedicated connection, `describeTable`, `estimateRowCounts` |
| `src/db/sqlite-driver.ts` | create | better-sqlite3 / `node:sqlite` behind one interface |
| `src/db/sqlite.ts` | modify | use the driver, `describeTable` |
| `src/chatdb.ts` | modify | pass dialect to the guard, and `readOnly` and timeout to execute |
| `src/demo/generate.ts`, `src/demo/index.ts` | create | seeded demo store and cache-dir bootstrap |
| `src/mcp/format.ts` | create | rows → capped markdown table |
| `src/mcp/server.ts` | create | `createChatDBMcpServer` (tools, resource, prompt) |
| `src/mcp/cli.ts` | create | `chatdb mcp` argument parsing and stdio transport |
| `src/mcp/index.ts` | create | public `@tiveor/chatdb/mcp` entry |
| `src/cli/index.ts`, `src/cli/output.ts` | modify | `mcp` subcommand, `--demo`, version |
| `src/index.ts` | modify | export the new types and helpers |
| `scripts/smoke-mcp.mjs` | create | end-to-end stdio smoke test |
| `src/__tests__/*` | modify/create | tests per task |
| `.github/**`, `.changeset/**`, community `.md` files | create | CI, release, contributor docs |
| `README.md`, `packages/chatdb-sdk/README.md`, `CHANGELOG.md`, `docs/demo/*` | modify/create | docs |

---

### Task 1: Repo chores and dependencies

**Files:**
- Modify: `pnpm-workspace.yaml` (already edited: `allowBuilds` set to `true`), `.gitignore`, `package.json` (root), `packages/chatdb-sdk/package.json`
- Delete from git: `packages/chatdb-sdk/coverage/`

- [ ] **Step 1: Stop tracking the coverage output and ignore it**

From the repo root:
```bash
git rm -r -q --cached packages/chatdb-sdk/coverage
printf '\n# Test coverage output\ncoverage/\n' >> .gitignore
```

- [ ] **Step 2: Root `package.json`**

Replace the root `package.json` with:
```json
{
  "name": "chatdb",
  "private": true,
  "packageManager": "pnpm@12.4.1",
  "scripts": {
    "dev": "concurrently \"pnpm --filter server dev\" \"pnpm --filter client dev\"",
    "dev:server": "pnpm --filter server dev",
    "dev:client": "pnpm --filter client dev",
    "build": "pnpm --filter @tiveor/chatdb build",
    "test": "pnpm --filter @tiveor/chatdb test",
    "typecheck": "pnpm --filter @tiveor/chatdb lint",
    "changeset": "changeset",
    "release": "pnpm --filter @tiveor/chatdb build && changeset publish"
  },
  "devDependencies": {
    "@changesets/cli": "^2.29.0",
    "concurrently": "^9.1.0"
  }
}
```
(The old `pnpm.onlyBuiltDependencies` field is replaced by `allowBuilds` in `pnpm-workspace.yaml`, which is how pnpm 12 does it.)

- [ ] **Step 3: SDK dependencies and engines**

In `packages/chatdb-sdk/package.json`:
- Replace `"dependencies": {}` with:
```json
"dependencies": {
  "@modelcontextprotocol/sdk": "^1.32.2",
  "mysql2": "^3.11.0",
  "pg": "^8.13.0",
  "zod": "^4.0.0"
},
```
- Replace the `peerDependencies` and `peerDependenciesMeta` blocks with:
```json
"peerDependencies": {
  "better-sqlite3": ">=11.0.0"
},
"peerDependenciesMeta": {
  "better-sqlite3": { "optional": true }
},
```
- Remove `"pg"` and `"mysql2"` from `devDependencies`, and add `"@types/node": "^22.13.0"`.
- Set `"engines": { "node": ">=22.13" }`.
- Add these keywords: `"mcp"`, `"model-context-protocol"`, `"claude"`, `"cursor"`.

- [ ] **Step 4: Install and verify the baseline still passes**

```bash
cd /Users/alvarotech/dev/chatdb/chatdb && pnpm install && pnpm test && pnpm typecheck
```
Expected: 256 tests pass and tsc prints no errors.

- [ ] **Step 5: Commit**

```bash
git add -A .gitignore package.json pnpm-workspace.yaml pnpm-lock.yaml packages/chatdb-sdk/package.json packages/chatdb-sdk/coverage
git commit -m "chore: untrack coverage, move db drivers to deps, require node 22.13"
```

---

### Task 2: Hardened SQL guard

**Files:**
- Rewrite: `packages/chatdb-sdk/src/guard/sql-guard.ts`
- Test: `packages/chatdb-sdk/src/__tests__/sql-guard.test.ts` (append; all existing tests must keep passing)

- [ ] **Step 1: Write the failing tests**

Append to `src/__tests__/sql-guard.test.ts`. Update the existing import line to `import { validateSQL, ensureLimit, maskSql, stripComments } from "../guard/sql-guard.js";`.
```ts
describe("maskSql / stripComments", () => {
  it("removes line and block comments", () => {
    expect(maskSql("SELECT 1 -- DROP TABLE x\n FROM t /* DELETE */").replace(/\s+/g, " ").trim())
      .toBe("SELECT 1 FROM t");
  });

  it("blanks single-quoted strings including doubled quotes", () => {
    expect(maskSql("SELECT 'it''s; DELETE' AS x")).toBe("SELECT '' AS x");
  });

  it("keeps double-quoted identifier contents so function names stay visible", () => {
    expect(maskSql('SELECT "pg_sleep"(1)')).toContain("pg_sleep");
  });

  it("blanks postgres dollar-quoted strings", () => {
    expect(maskSql("SELECT $$; DROP TABLE x$$, $tag$ DELETE $tag$")).toBe("SELECT '', ''");
  });

  it("does not treat $1 parameters as dollar quotes", () => {
    expect(maskSql("SELECT $1, $2")).toBe("SELECT $1, $2");
  });

  it("applies backslash escapes only for mysql", () => {
    // In MySQL the string is: a\' , sleep(5) -- ; the closing quote is the last one.
    expect(maskSql("SELECT 'a\\' , sleep(5) -- '", "mysql")).toBe("SELECT ''");
    // In Postgres the backslash is literal, so sleep(5) is outside the string.
    expect(maskSql("SELECT 'a\\' , sleep(5) -- '", "postgresql")).toContain("sleep(5)");
  });

  it("exposes MySQL executable comment contents when masking", () => {
    expect(maskSql("SELECT 1 /*! , sleep(5) */", "mysql")).toContain("sleep(5)");
  });

  it("stripComments keeps strings and optimizer hints intact", () => {
    expect(stripComments("SELECT /*+ INDEX(t) */ 'a -- b' FROM t -- tail")).toBe("SELECT /*+ INDEX(t) */ 'a -- b' FROM t  ");
  });
});

describe("validateSQL hardening", () => {
  const blocked: Array<[string, string]> = [
    ["SELECT * FROM t FOR UPDATE", "FOR UPDATE"],
    ["SELECT * FROM t FOR NO KEY UPDATE", "FOR UPDATE"],
    ["SELECT * FROM t FOR SHARE", "FOR SHARE"],
    ["SELECT * FROM t LOCK IN SHARE MODE", "LOCK IN SHARE MODE"],
    ["SELECT * INTO new_table FROM t", "INTO"],
    ["SELECT * FROM t INTO OUTFILE '/tmp/x'", "INTO"],
    ["WITH x AS (SELECT 1) MERGE t USING x ON true WHEN MATCHED THEN DO NOTHING", "MERGE"],
    ["SELECT pg_terminate_backend(123)", "pg_terminate_backend"],
    ["SELECT pg_sleep(100)", "pg_sleep"],
    ["SELECT pg_sleep_for('1 day')", "pg_sleep_for"],
    ['SELECT "pg_sleep"(100)', "pg_sleep"],
    ["SELECT pg_catalog.pg_read_file('/etc/passwd')", "pg_read_file"],
    ["SELECT lo_import('/etc/passwd')", "lo_import"],
    ["SELECT dblink_exec('x', 'DROP TABLE t')", "dblink_exec"],
    ["SELECT set_config('statement_timeout', '0', false)", "set_config"],
    ["SELECT nextval('seq')", "nextval"],
    ["SELECT SLEEP(10)", "SLEEP"],
    ["SELECT BENCHMARK(1000000000, MD5('x'))", "BENCHMARK"],
    ["SELECT LOAD_FILE('/etc/passwd')", "LOAD_FILE"],
    ["SELECT load_extension('evil')", "load_extension"],
  ];

  it.each(blocked)("blocks %s", (sql, fragment) => {
    const result = validateSQL(sql);
    expect(result.valid).toBe(false);
    expect(result.error?.toLowerCase()).toContain(fragment.toLowerCase());
  });

  it("blocks hidden statements after a comment-wrapped semicolon trick", () => {
    expect(validateSQL("SELECT 1 /* ; */ ; DELETE FROM t").valid).toBe(false);
  });

  it("blocks mysql executable comments that hide a function", () => {
    expect(validateSQL("SELECT 1 /*! , SLEEP(10) */", { dialect: "mysql" }).valid).toBe(false);
  });

  it("allows a leading comment before SELECT", () => {
    expect(validateSQL("-- top customers\nSELECT * FROM customers")).toEqual({ valid: true });
  });

  it("allows REPLACE() as a string function", () => {
    expect(validateSQL("SELECT REPLACE(name, 'a', 'b') FROM t")).toEqual({ valid: true });
  });

  it("allows window functions and CTEs", () => {
    expect(validateSQL(
      "WITH r AS (SELECT customer_id, SUM(total) AS s FROM orders GROUP BY 1) SELECT customer_id, RANK() OVER (ORDER BY s DESC) FROM r",
    )).toEqual({ valid: true });
  });

  it("allows blocked words inside dollar-quoted strings", () => {
    expect(validateSQL("SELECT $$DELETE everything$$ AS note")).toEqual({ valid: true });
  });
});

describe("ensureLimit hardening", () => {
  it("appends LIMIT after a trailing comment instead of inside it", () => {
    expect(ensureLimit("SELECT * FROM t -- note", 10)).toBe("SELECT * FROM t LIMIT 10");
  });

  it("does not treat a LIMIT inside a subquery as the outer limit", () => {
    expect(ensureLimit("SELECT * FROM (SELECT * FROM t LIMIT 5) s", 10))
      .toBe("SELECT * FROM (SELECT * FROM t LIMIT 5) s LIMIT 10");
  });

  it("does not treat LIMIT inside a string as a limit", () => {
    expect(ensureLimit("SELECT * FROM t WHERE note = 'LIMIT 5'", 10))
      .toBe("SELECT * FROM t WHERE note = 'LIMIT 5' LIMIT 10");
  });

  it("lowers a LIMIT larger than maxRows", () => {
    expect(ensureLimit("SELECT * FROM t LIMIT 100000", 500)).toBe("SELECT * FROM t LIMIT 500");
  });

  it("lowers LIMIT n OFFSET m and keeps the offset", () => {
    expect(ensureLimit("SELECT * FROM t LIMIT 9999 OFFSET 20", 50)).toBe("SELECT * FROM t LIMIT 50 OFFSET 20");
  });

  it("lowers mysql LIMIT offset, count", () => {
    expect(ensureLimit("SELECT * FROM t LIMIT 20, 9999", 50, "mysql")).toBe("SELECT * FROM t LIMIT 20, 50");
  });

  it("applies the trailing LIMIT to a whole UNION", () => {
    expect(ensureLimit("SELECT a FROM x UNION SELECT a FROM y ORDER BY a", 10))
      .toBe("SELECT a FROM x UNION SELECT a FROM y ORDER BY a LIMIT 10");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/__tests__/sql-guard.test.ts`
Expected: FAIL. `maskSql`/`stripComments` are not exported, and the new hardening cases fail.

- [ ] **Step 3: Implement `src/guard/sql-guard.ts`**

Replace the whole file with:
```ts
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
```

- [ ] **Step 4: Run the guard tests**

Run: `pnpm vitest run src/__tests__/sql-guard.test.ts`
Expected: PASS, both the old and new tests. If the `stripComments` expectation fails only on trailing whitespace, keep the implementation and fix the expected string to the exact output. The behavior that matters is that the comment text is gone and the string survives.

- [ ] **Step 5: Run the full suite**

Run: `pnpm test && pnpm lint`
Expected: all pass. `chatdb.test.ts` still passes because the new parameters are optional.

- [ ] **Step 6: Commit**

```bash
git add src/guard/sql-guard.ts src/__tests__/sql-guard.test.ts
git commit -m "fix(guard): lex comments and quotes before checks, block side-effect functions"
```

---

### Task 3: Adapter contract and Postgres read-only execution

**Files:**
- Modify: `src/db/types.ts`, `src/db/base.ts`, `src/db/postgres.ts`
- Test: `src/__tests__/db-postgres.test.ts` (replace the `// === execute ===` block, lines 37–105)

- [ ] **Step 1: Extend `src/db/types.ts`**

Replace the `DatabaseAdapter` interface and add the new types:
```ts
export interface ExecuteOptions {
  /** Run inside a read-only transaction. Default: true */
  readOnly?: boolean;
  /** Statement timeout in milliseconds. Default: the adapter's configured timeout. */
  timeoutMs?: number;
}

export interface ColumnDescription {
  name: string;
  type: string;
  nullable: boolean;
  default: string | null;
}

export interface ForeignKeyDescription {
  column: string;
  referencesTable: string;
  referencesColumn: string;
}

export interface TableDescription {
  table: string;
  schema: string;
  columns: ColumnDescription[];
  primaryKey: string[];
  foreignKeys: ForeignKeyDescription[];
}

export interface DatabaseAdapter {
  readonly dialect: DatabaseDialect;
  readonly defaultSchema: string;

  execute(sql: string, schema?: string, options?: ExecuteOptions): Promise<QueryResultRaw>;
  rawQuery<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  getSchemaText(schemaName?: string): Promise<string>;
  listSchemas(): Promise<string[]>;
  listTables(schemaName?: string): Promise<string[]>;
  getColumns(schemaName?: string): Promise<TableColumnInfo[]>;
  describeTable(table: string, schemaName?: string): Promise<TableDescription>;
  /** Cheap row-count estimates keyed by table name; tables without an estimate are omitted. */
  estimateRowCounts(schemaName?: string): Promise<Record<string, number>>;
  close(): Promise<void>;
}
```

- [ ] **Step 2: Extend `src/db/base.ts`**

Replace the file with:
```ts
import type { DatabaseDialect } from "../types.js";
import { DatabaseError } from "../utils/errors.js";
import type {
  DatabaseAdapter,
  ExecuteOptions,
  QueryResultRaw,
  TableColumnInfo,
  TableDescription,
} from "./types.js";

/** Quote an identifier for the given dialect. */
export function quoteIdent(dialect: DatabaseDialect, name: string): string {
  return dialect === "mysql"
    ? "`" + name.replace(/`/g, "``") + "`"
    : '"' + name.replace(/"/g, '""') + '"';
}

export abstract class BaseDatabaseAdapter implements DatabaseAdapter {
  abstract readonly dialect: DatabaseDialect;
  abstract readonly defaultSchema: string;

  abstract execute(sql: string, schema?: string, options?: ExecuteOptions): Promise<QueryResultRaw>;
  abstract rawQuery<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  abstract getColumns(schemaName?: string): Promise<TableColumnInfo[]>;
  abstract listSchemas(): Promise<string[]>;
  abstract listTables(schemaName?: string): Promise<string[]>;
  abstract describeTable(table: string, schemaName?: string): Promise<TableDescription>;
  abstract close(): Promise<void>;

  async estimateRowCounts(_schemaName?: string): Promise<Record<string, number>> {
    return {};
  }

  /**
   * Match a user-supplied table name against the real table list (exact, then case-insensitive).
   * The returned name is safe to quote into SQL because it came from the catalog.
   */
  protected async resolveTableName(table: string, schemaName: string): Promise<string> {
    const tables = await this.listTables(schemaName);
    const match =
      tables.find((t) => t === table) ??
      tables.find((t) => t.toLowerCase() === table.toLowerCase());
    if (!match) {
      const shown = tables.slice(0, 50).join(", ");
      throw new DatabaseError(
        `Table "${table}" not found in schema "${schemaName}". Available tables: ${shown || "(none)"}`,
        this.dialect,
      );
    }
    return match;
  }

  /** Compact schema format for LLM consumption: "users(id bigint, name varchar)" */
  async getSchemaText(schemaName?: string): Promise<string> {
    const columns = await this.getColumns(schemaName ?? this.defaultSchema);
    const tables = new Map<string, TableColumnInfo[]>();
    for (const col of columns) {
      const list = tables.get(col.tableName) ?? [];
      list.push(col);
      tables.set(col.tableName, list);
    }
    const lines: string[] = [];
    for (const [table, cols] of tables) {
      const colStr = cols.map((c) => `${c.columnName} ${c.dataType}`).join(", ");
      lines.push(`${table}(${colStr})`);
    }
    return lines.join("\n");
  }
}
```

- [ ] **Step 3: Write the failing Postgres tests**

In `src/__tests__/db-postgres.test.ts`, replace everything from `// === execute ===` up to (not including) `// === rawQuery ===` with:
```ts
  // === execute ===

  const CONTROL = /^(BEGIN|SET LOCAL|ROLLBACK|COMMIT)/;
  function respondWith(result: unknown) {
    mockClient.query.mockImplementation(async (sql: string) => (CONTROL.test(sql) ? undefined : result));
  }
  const issued = () => mockClient.query.mock.calls.map((c) => c[0]);

  it("execute runs the query inside a read-only transaction", async () => {
    respondWith({ fields: [{ name: "id" }, { name: "name" }], rows: [{ id: 1, name: "Alice" }], rowCount: 1 });

    const result = await adapter.execute("SELECT * FROM users", "public");
    expect(issued()).toEqual([
      "BEGIN READ ONLY",
      "SET LOCAL statement_timeout = 10000",
      'SET LOCAL search_path TO "public", public',
      "SELECT * FROM users",
      "ROLLBACK",
    ]);
    expect(result.columns).toEqual(["id", "name"]);
    expect(result.rows).toEqual([{ id: 1, name: "Alice" }]);
    expect(result.rowCount).toBe(1);
  });

  it("execute honors a timeout override", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1", "public", { timeoutMs: 250 });
    expect(issued()).toContain("SET LOCAL statement_timeout = 250");
  });

  it("execute commits a writable transaction when readOnly is false", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1", "public", { readOnly: false });
    expect(issued()[0]).toBe("BEGIN");
    expect(issued().at(-1)).toBe("COMMIT");
  });

  it("execute rolls back, releases and wraps errors", async () => {
    mockClient.query.mockImplementation(async (sql: string) => {
      if (CONTROL.test(sql)) return undefined;
      throw new Error("cannot execute INSERT in a read-only transaction");
    });

    await expect(adapter.execute("INSERT INTO t VALUES (1)")).rejects.toThrow(DatabaseError);
    expect(issued().at(-1)).toBe("ROLLBACK");
    expect(mockClient.release).toHaveBeenCalled();
  });

  it("execute sanitizes schema name", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1", "my; DROP TABLE--schema");
    expect(issued()).toContain('SET LOCAL search_path TO "myDROPTABLE--schema", public');
  });

  it("execute defaults schema to public", async () => {
    respondWith({ fields: [], rows: [], rowCount: 0 });
    await adapter.execute("SELECT 1");
    expect(issued()).toContain('SET LOCAL search_path TO "public", public');
  });

  it("execute handles null rowCount", async () => {
    respondWith({ fields: [], rows: [], rowCount: null });
    const result = await adapter.execute("SELECT 1");
    expect(result.rowCount).toBe(0);
  });

```
Also add `mockClient.query.mockReset();` as the first line inside the existing `beforeEach`, so implementations don't leak between tests.

- [ ] **Step 4: Run the tests to verify they fail**

Run: `pnpm vitest run src/__tests__/db-postgres.test.ts`
Expected: FAIL. No `BEGIN READ ONLY` is issued yet.

- [ ] **Step 5: Implement in `src/db/postgres.ts`**

Change the import line to `import type { ExecuteOptions, QueryResultRaw, TableColumnInfo, TableDescription } from "./types.js";` and replace `execute` with:
```ts
  async execute(sql: string, schema = "public", options: ExecuteOptions = {}): Promise<QueryResultRaw> {
    const { readOnly = true, timeoutMs = this.timeout } = options;
    const pool = await this.getPool();
    const client = await pool.connect();
    const safeName = schema.replace(/[^a-zA-Z0-9_\-]/g, "");
    try {
      await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
      await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`);
      await client.query(`SET LOCAL search_path TO "${safeName}", public`);
      const result = await client.query(sql);
      await client.query(readOnly ? "ROLLBACK" : "COMMIT");
      return {
        columns: result.fields.map((f: any) => f.name),
        rows: result.rows,
        rowCount: result.rowCount ?? 0,
      };
    } catch (err: any) {
      await client.query("ROLLBACK").catch(() => {});
      throw new DatabaseError(err.message, this.dialect);
    } finally {
      client.release();
    }
  }
```
Add a temporary stub so the class compiles. Task 7 replaces it:
```ts
  async describeTable(table: string, schemaName = "public"): Promise<TableDescription> {
    throw new DatabaseError(`describeTable not implemented (${schemaName}.${table})`, this.dialect);
  }
```

- [ ] **Step 6: Run the Postgres tests**

Run: `pnpm vitest run src/__tests__/db-postgres.test.ts`
Expected: PASS.

- [ ] **Step 7: Add the same temporary `describeTable` stub to MySQL and SQLite**

In `src/db/mysql.ts` and `src/db/sqlite.ts`, add the stub above (default schema `this.defaultSchema` for MySQL, `"main"` for SQLite) and import `TableDescription`. Run `pnpm lint`. Expected: clean.

- [ ] **Step 8: Commit**

```bash
git add src/db src/__tests__/db-postgres.test.ts
git commit -m "feat(db): run postgres queries in a read-only transaction with timeout"
```

---

### Task 4: MySQL read-only execution on a dedicated connection

**Files:**
- Modify: `src/db/mysql.ts`
- Test: `src/__tests__/db-mysql.test.ts`

- [ ] **Step 1: Write the failing tests**

At the top of `db-mysql.test.ts`, replace the `mockPool` definition with:
```ts
const mockConn = {
  query: vi.fn(),
  release: vi.fn(),
};
const mockPool = {
  query: vi.fn(),
  end: vi.fn(),
  getConnection: vi.fn().mockResolvedValue(mockConn),
};
```
In `beforeEach`, after `vi.clearAllMocks();`, add `mockConn.query.mockReset(); mockPool.getConnection.mockResolvedValue(mockConn);`.

Replace the `// === execute ===` block (the three `execute` tests) with:
```ts
  // === execute ===

  const CONTROL = /^(USE|SET SESSION|START TRANSACTION|ROLLBACK|COMMIT)/;
  function respondWith(rows: unknown[], fields: unknown[]) {
    mockConn.query.mockImplementation(async (sql: string) => (CONTROL.test(sql) ? [[], []] : [rows, fields]));
  }
  const issued = () => mockConn.query.mock.calls.map((c) => c[0]);

  it("execute runs USE, timeout and the query inside a read-only transaction", async () => {
    respondWith([{ id: 1, name: "Alice" }], [{ name: "id" }, { name: "name" }]);

    const result = await adapter.execute("SELECT * FROM users", "mydb");
    expect(issued()).toEqual([
      "USE `mydb`",
      "SET SESSION max_execution_time = 10000",
      "START TRANSACTION READ ONLY",
      "SELECT * FROM users",
      "ROLLBACK",
    ]);
    expect(result.columns).toEqual(["id", "name"]);
    expect(result.rows).toEqual([{ id: 1, name: "Alice" }]);
    expect(result.rowCount).toBe(1);
    expect(mockConn.release).toHaveBeenCalled();
  });

  it("execute without schema skips USE", async () => {
    respondWith([{ n: 1 }], [{ name: "n" }]);
    await adapter.execute("SELECT 1 AS n");
    expect(issued()).not.toContain("USE `mydb`");
    expect(issued()[0]).toBe("SET SESSION max_execution_time = 10000");
  });

  it("execute keeps going when max_execution_time is unsupported (MariaDB)", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (sql.startsWith("SET SESSION")) throw new Error("Unknown system variable 'max_execution_time'");
      return CONTROL.test(sql) ? [[], []] : [[{ n: 1 }], [{ name: "n" }]];
    });
    const result = await adapter.execute("SELECT 1 AS n");
    expect(result.rowCount).toBe(1);
  });

  it("execute rolls back, releases and wraps errors", async () => {
    mockConn.query.mockImplementation(async (sql: string) => {
      if (CONTROL.test(sql)) return [[], []];
      throw new Error("Cannot execute statement in a READ ONLY transaction.");
    });
    await expect(adapter.execute("INSERT INTO t VALUES (1)", "mydb")).rejects.toThrow(DatabaseError);
    expect(issued().at(-1)).toBe("ROLLBACK");
    expect(mockConn.release).toHaveBeenCalled();
  });

  it("execute commits when readOnly is false", async () => {
    respondWith([], []);
    await adapter.execute("SELECT 1", undefined, { readOnly: false, timeoutMs: 500 });
    expect(issued()).toEqual(["SET SESSION max_execution_time = 500", "START TRANSACTION", "SELECT 1", "COMMIT"]);
  });

```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/__tests__/db-mysql.test.ts`
Expected: FAIL. `execute` still uses `pool.query`.

- [ ] **Step 3: Implement in `src/db/mysql.ts`**

Change the import to include `ExecuteOptions`, then replace `execute` with:
```ts
  async execute(sql: string, schema?: string, options: ExecuteOptions = {}): Promise<QueryResultRaw> {
    const { readOnly = true, timeoutMs = this.timeout } = options;
    const pool = await this.getPool();
    // One connection for the whole sequence: USE and the transaction must share a session.
    const conn = await pool.getConnection();
    try {
      if (schema) {
        const safeName = schema.replace(/[^a-zA-Z0-9_\-]/g, "");
        await conn.query(`USE \`${safeName}\``);
      }
      try {
        await conn.query(`SET SESSION max_execution_time = ${Math.max(1, Math.floor(timeoutMs))}`);
      } catch {
        // MariaDB does not have max_execution_time; the pool connectTimeout still applies.
      }
      await conn.query(readOnly ? "START TRANSACTION READ ONLY" : "START TRANSACTION");
      const [rows, fields] = await conn.query(sql);
      await conn.query(readOnly ? "ROLLBACK" : "COMMIT");
      return {
        columns: fields?.map((f: any) => f.name) ?? [],
        rows: Array.isArray(rows) ? rows : [],
        rowCount: Array.isArray(rows) ? rows.length : 0,
      };
    } catch (err: any) {
      await conn.query("ROLLBACK").catch(() => {});
      throw new DatabaseError(err.message, this.dialect);
    } finally {
      conn.release();
    }
  }
```

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run src/__tests__/db-mysql.test.ts && pnpm lint`
Expected: PASS and clean.

- [ ] **Step 5: Commit**

```bash
git add src/db/mysql.ts src/__tests__/db-mysql.test.ts
git commit -m "feat(db): run mysql queries in a read-only transaction on one connection"
```

---

### Task 5: SQLite driver with a `node:sqlite` fallback

**Files:**
- Create: `src/db/sqlite-driver.ts`
- Modify: `src/db/sqlite.ts`, `src/db/registry.ts`
- Test: `src/__tests__/db-sqlite.test.ts` (adjust), create `src/__tests__/db-sqlite-real.test.ts`

- [ ] **Step 1: Write the failing real-file test**

Create `src/__tests__/db-sqlite-real.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSqlite, type SqliteDriverName } from "../db/sqlite-driver.js";
import { SQLiteAdapter } from "../db/sqlite.js";
import { DatabaseError } from "../utils/errors.js";

let dir: string;
let file: string;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "chatdb-sqlite-"));
  file = join(dir, "fixture.sqlite");
  const conn = await openSqlite(file, { readOnly: false, driver: "node:sqlite" });
  conn.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL, region TEXT DEFAULT 'West');
    CREATE TABLE orders (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      total_cents INTEGER NOT NULL
    );
    INSERT INTO customers (id, name) VALUES (1, 'Ada'), (2, 'Grace');
    INSERT INTO orders (id, customer_id, total_cents) VALUES (1, 1, 1200), (2, 1, 800), (3, 2, 500);
  `);
  conn.close();
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe.each<SqliteDriverName>(["better-sqlite3", "node:sqlite"])("SQLiteAdapter on a real file (%s)", (driver) => {
  it("runs SELECT and returns plain objects", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const result = await adapter.execute("SELECT id, name FROM customers ORDER BY id");
    expect(result.rows).toEqual([{ id: 1, name: "Ada" }, { id: 2, name: "Grace" }]);
    expect(Object.getPrototypeOf(result.rows[0])).toBe(Object.prototype);
    await adapter.close();
  });

  it("returns column names for empty results", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const result = await adapter.execute("SELECT id, name FROM customers WHERE id < 0");
    expect(result.columns).toEqual(["id", "name"]);
    await adapter.close();
  });

  it("rejects writes at the database level", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    await expect(adapter.execute("INSERT INTO customers (id, name) VALUES (3, 'Eve')")).rejects.toThrow(DatabaseError);
    const check = await adapter.execute("SELECT COUNT(*) AS n FROM customers");
    expect(check.rows[0]).toEqual({ n: 2 });
    await adapter.close();
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `pnpm vitest run src/__tests__/db-sqlite-real.test.ts`
Expected: FAIL. `../db/sqlite-driver.js` does not exist.

- [ ] **Step 3: Create `src/db/sqlite-driver.ts`**

```ts
export type SqliteDriverName = "better-sqlite3" | "node:sqlite";

export interface SqliteStatement {
  all(...params: unknown[]): Record<string, unknown>[];
  run(...params: unknown[]): unknown;
  columnNames(): string[];
}

export interface SqliteConnection {
  readonly driver: SqliteDriverName;
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  close(): void;
}

export interface OpenSqliteOptions {
  readOnly: boolean;
  /** Force a driver. Default: better-sqlite3 when installed, otherwise node:sqlite. */
  driver?: SqliteDriverName;
}

export async function openSqlite(path: string, options: OpenSqliteOptions): Promise<SqliteConnection> {
  if (options.driver !== "node:sqlite") {
    const mod: any = await import("better-sqlite3").catch(() => null);
    if (mod) return wrapBetterSqlite(mod.default ?? mod, path, options.readOnly);
    if (options.driver === "better-sqlite3") {
      throw new Error("SQLite driver better-sqlite3 is not installed. Install it: npm install better-sqlite3");
    }
  }
  const nodeSqlite: any = await import("node:sqlite").catch(() => null);
  if (!nodeSqlite?.DatabaseSync) {
    throw new Error("No SQLite driver available. Use Node.js >= 22.13 or install better-sqlite3.");
  }
  return wrapNodeSqlite(nodeSqlite.DatabaseSync, path, options.readOnly);
}

function wrapBetterSqlite(Database: any, path: string, readOnly: boolean): SqliteConnection {
  const db = readOnly ? new Database(path, { readonly: true }) : new Database(path);
  return {
    driver: "better-sqlite3",
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        all: (...params) => stmt.all(...params),
        run: (...params) => stmt.run(...params),
        columnNames: () => {
          try {
            return stmt.columns?.()?.map((c: any) => c.name) ?? [];
          } catch {
            return [];
          }
        },
      };
    },
    exec: (sql) => {
      db.exec(sql);
    },
    close: () => db.close(),
  };
}

function wrapNodeSqlite(DatabaseSync: any, path: string, readOnly: boolean): SqliteConnection {
  const db = new DatabaseSync(path, { readOnly });
  return {
    driver: "node:sqlite",
    prepare(sql) {
      const stmt = db.prepare(sql);
      return {
        // node:sqlite returns null-prototype rows; copy them into plain objects.
        all: (...params) => stmt.all(...params).map((row: Record<string, unknown>) => ({ ...row })),
        run: (...params) => stmt.run(...params),
        columnNames: () => (typeof stmt.columns === "function" ? stmt.columns().map((c: any) => c.name) : []),
      };
    },
    exec: (sql) => {
      db.exec(sql);
    },
    close: () => db.close(),
  };
}
```

- [ ] **Step 4: Rewrite the connection handling in `src/db/sqlite.ts`**

Replace the top of the class (imports, fields, constructor, `getDb`, `execute`, `rawQuery`) with the code below, and rename every remaining `this.db` / `getDb()` usage in `close()` to `this.conn`:
```ts
import type { DatabaseDialect } from "../types.js";
import { DatabaseError } from "../utils/errors.js";
import { BaseDatabaseAdapter } from "./base.js";
import { openSqlite, type SqliteConnection, type SqliteDriverName } from "./sqlite-driver.js";
import type { ExecuteOptions, QueryResultRaw, TableColumnInfo, TableDescription } from "./types.js";

export class SQLiteAdapter extends BaseDatabaseAdapter {
  readonly dialect: DatabaseDialect = "sqlite";
  readonly defaultSchema = "main";
  private conn: SqliteConnection | null = null;

  constructor(
    private filePath: string,
    private driver?: SqliteDriverName,
  ) {
    super();
  }

  private async getConn(): Promise<SqliteConnection> {
    if (!this.conn) {
      try {
        // Always read-only: SQLite has no per-statement read-only transaction, so the
        // connection itself is the barrier. allowWrites does not apply to SQLite.
        this.conn = await openSqlite(this.filePath, { readOnly: true, driver: this.driver });
      } catch (err: any) {
        throw new DatabaseError(err.message, this.dialect);
      }
    }
    return this.conn;
  }

  async execute(sql: string, _schema?: string, _options?: ExecuteOptions): Promise<QueryResultRaw> {
    const conn = await this.getConn();
    try {
      const stmt = conn.prepare(sql);
      const rows = stmt.all();
      const columns = rows.length > 0 ? Object.keys(rows[0]) : stmt.columnNames();
      return { columns, rows, rowCount: rows.length };
    } catch (err: any) {
      throw new DatabaseError(err.message, this.dialect);
    }
  }

  async rawQuery<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const conn = await this.getConn();
    const stmt = conn.prepare(sql);
    return (params ? stmt.all(...params) : stmt.all()) as T[];
  }
```
`close()` becomes:
```ts
  async close(): Promise<void> {
    if (this.conn) {
      this.conn.close();
      this.conn = null;
    }
  }
```

- [ ] **Step 5: Adjust the mocked unit tests**

In `src/__tests__/db-sqlite.test.ts`:
- Delete the test `"execute sets WAL journal mode"`. The pragma was a no-op on a read-only connection and has been removed.
- If any test asserts the old missing-driver message `"SQLite driver not found"`, change the expectation to `toThrow(DatabaseError)`.
- Keep `"execute opens db in readonly mode"`. It still expects `MockDatabase` to be called with `("./test.db", { readonly: true })`.

- [ ] **Step 6: Run the tests**

Run: `pnpm vitest run src/__tests__/db-sqlite.test.ts src/__tests__/db-sqlite-real.test.ts && pnpm lint`
Expected: PASS for both drivers. If vitest cannot resolve `node:sqlite`, add `server: { deps: { external: [/^node:/] } }` under `test` in `vitest.config.ts` and run again.

- [ ] **Step 7: Commit**

```bash
git add src/db/sqlite-driver.ts src/db/sqlite.ts src/__tests__/db-sqlite.test.ts src/__tests__/db-sqlite-real.test.ts vitest.config.ts
git commit -m "feat(db): fall back to node:sqlite when better-sqlite3 is not installed"
```

---

### Task 6: Wire dialect, readOnly and timeout through ChatDB

**Files:**
- Modify: `src/chatdb.ts` (steps 7–9 inside `query()`)
- Test: `src/__tests__/chatdb.test.ts`

- [ ] **Step 1: Update the tests**

In `chatdb.test.ts`, add `describeTable: vi.fn(), estimateRowCounts: vi.fn().mockResolvedValue({}),` to `createMockDB()`. Replace the two `toHaveBeenCalledWith` assertions in `"query calls db.execute with correct SQL"` and `"query passes schema to db.execute"` with:
```ts
    expect(mockDB.execute).toHaveBeenCalledWith(
      expect.stringContaining("SELECT COUNT(*)"),
      "public",
      { readOnly: true, timeoutMs: 10_000 },
    );
```
and
```ts
    expect(mockDB.execute).toHaveBeenCalledWith(
      expect.any(String),
      "analytics",
      expect.objectContaining({ readOnly: true }),
    );
```
Add a new test:
```ts
  it("query executes writable when allowWrites=true", async () => {
    const llm = createMockLLM('{"sql":"DELETE FROM users","explanation":"deleted","chartType":"table"}');
    vi.mocked(resolveLLMProvider).mockResolvedValue(llm);
    const db = new ChatDB({ database: "pg://localhost/test", llm: { url: "http://localhost:1234" }, allowWrites: true });
    await db.query("delete everyone");
    expect(mockDB.execute).toHaveBeenCalledWith(expect.any(String), "public", { readOnly: false, timeoutMs: 10_000 });
  });
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/__tests__/chatdb.test.ts`
Expected: FAIL. `execute` is called with only 2 arguments.

- [ ] **Step 3: Implement**

In `src/chatdb.ts`, replace steps 7–9:
```ts
    // 7. Validate SQL
    const dialect = this.db.dialect;
    const validation = validateSQL(parsed.sql, { allowWrites: this.config.allowWrites, dialect });
    if (!validation.valid) {
      throw new ValidationError(validation.error!, parsed.sql);
    }

    // 8. Ensure LIMIT
    const safeSql = ensureLimit(parsed.sql, this.config.maxRows, dialect);

    // 9. Execute query (read-only transaction unless writes are explicitly allowed)
    const queryResult = await this.db.execute(safeSql, schema, {
      readOnly: !this.config.allowWrites,
      timeoutMs: this.config.queryTimeout,
    });
```

- [ ] **Step 4: Run the full suite**

Run: `pnpm test && pnpm lint`
Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/chatdb.ts src/__tests__/chatdb.test.ts
git commit -m "feat(sdk): execute generated sql read-only with dialect-aware guard"
```

---

### Task 7: `describeTable` and row-count estimates

**Files:**
- Modify: `src/db/postgres.ts`, `src/db/mysql.ts`, `src/db/sqlite.ts`
- Test: `src/__tests__/db-describe.test.ts` (create), `src/__tests__/db-sqlite-real.test.ts` (append)

- [ ] **Step 1: Write the failing tests**

Append to the `describe.each` block in `db-sqlite-real.test.ts`:
```ts
  it("describes a table with primary and foreign keys", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const d = await adapter.describeTable("orders");
    expect(d.table).toBe("orders");
    expect(d.primaryKey).toEqual(["id"]);
    expect(d.columns.map((c) => c.name)).toEqual(["id", "customer_id", "total_cents"]);
    expect(d.columns.find((c) => c.name === "customer_id")?.nullable).toBe(false);
    expect(d.foreignKeys).toEqual([{ column: "customer_id", referencesTable: "customers", referencesColumn: "id" }]);
    await adapter.close();
  });

  it("matches table names case-insensitively and rejects unknown tables", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    expect((await adapter.describeTable("CUSTOMERS")).table).toBe("customers");
    await expect(adapter.describeTable("nope")).rejects.toThrow(/not found.*customers/);
    await adapter.close();
  });

  it("reports column defaults", async () => {
    const adapter = new SQLiteAdapter(file, driver);
    const d = await adapter.describeTable("customers");
    expect(d.columns.find((c) => c.name === "region")?.default).toBe("'West'");
    await adapter.close();
  });
```
Create `src/__tests__/db-describe.test.ts`, which tests the Postgres and MySQL mapping by stubbing `rawQuery`:
```ts
import { describe, it, expect, vi } from "vitest";
import { PostgresAdapter } from "../db/postgres.js";
import { MySQLAdapter } from "../db/mysql.js";

describe("PostgresAdapter.describeTable", () => {
  it("maps catalog rows into a TableDescription", async () => {
    const adapter = new PostgresAdapter("postgresql://localhost/test");
    vi.spyOn(adapter, "rawQuery").mockImplementation(async (sql: string) => {
      if (sql.includes("information_schema.tables")) return [{ table_name: "orders" }] as any;
      if (sql.includes("information_schema.columns")) {
        return [
          { name: "id", type: "integer", is_nullable: "NO", column_default: "nextval('orders_id_seq'::regclass)" },
          { name: "customer_id", type: "integer", is_nullable: "NO", column_default: null },
          { name: "note", type: "text", is_nullable: "YES", column_default: null },
        ] as any;
      }
      if (sql.includes("PRIMARY KEY")) return [{ name: "id" }] as any;
      if (sql.includes("pg_constraint")) return [{ column: "customer_id", ref_table: "customers", ref_column: "id" }] as any;
      throw new Error(`unexpected sql: ${sql}`);
    });

    const d = await adapter.describeTable("orders", "public");
    expect(d).toEqual({
      table: "orders",
      schema: "public",
      columns: [
        { name: "id", type: "integer", nullable: false, default: "nextval('orders_id_seq'::regclass)" },
        { name: "customer_id", type: "integer", nullable: false, default: null },
        { name: "note", type: "text", nullable: true, default: null },
      ],
      primaryKey: ["id"],
      foreignKeys: [{ column: "customer_id", referencesTable: "customers", referencesColumn: "id" }],
    });
  });

  it("returns non-negative row estimates only", async () => {
    const adapter = new PostgresAdapter("postgresql://localhost/test");
    vi.spyOn(adapter, "rawQuery").mockResolvedValue([
      { table_name: "orders", estimate: "1200" },
      { table_name: "never_analyzed", estimate: "-1" },
    ] as any);
    expect(await adapter.estimateRowCounts("public")).toEqual({ orders: 1200 });
  });
});

describe("MySQLAdapter.describeTable", () => {
  it("maps information_schema rows into a TableDescription", async () => {
    const adapter = new MySQLAdapter("mysql://root@localhost/shop");
    vi.spyOn(adapter, "rawQuery").mockImplementation(async (sql: string) => {
      if (sql.includes("information_schema.TABLES")) return [{ TABLE_NAME: "orders" }] as any;
      if (sql.includes("information_schema.COLUMNS")) {
        return [
          { name: "id", type: "int", is_nullable: "NO", column_default: null },
          { name: "customer_id", type: "int", is_nullable: "NO", column_default: null },
        ] as any;
      }
      if (sql.includes("'PRIMARY'")) return [{ name: "id" }] as any;
      if (sql.includes("REFERENCED_TABLE_NAME IS NOT NULL")) {
        return [{ column: "customer_id", ref_table: "customers", ref_column: "id" }] as any;
      }
      throw new Error(`unexpected sql: ${sql}`);
    });

    const d = await adapter.describeTable("orders");
    expect(d.schema).toBe("shop");
    expect(d.primaryKey).toEqual(["id"]);
    expect(d.foreignKeys).toEqual([{ column: "customer_id", referencesTable: "customers", referencesColumn: "id" }]);
    expect(d.columns[0]).toEqual({ name: "id", type: "int", nullable: false, default: null });
  });

  it("returns row estimates from information_schema", async () => {
    const adapter = new MySQLAdapter("mysql://root@localhost/shop");
    vi.spyOn(adapter, "rawQuery").mockResolvedValue([{ table_name: "orders", estimate: 42 }] as any);
    expect(await adapter.estimateRowCounts()).toEqual({ orders: 42 });
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/__tests__/db-describe.test.ts src/__tests__/db-sqlite-real.test.ts`
Expected: FAIL with "describeTable not implemented".

- [ ] **Step 3: Implement Postgres**

Replace the stub in `src/db/postgres.ts` with:
```ts
  async describeTable(table: string, schemaName = "public"): Promise<TableDescription> {
    const name = await this.resolveTableName(table, schemaName);
    const [columns, pk, fks] = await Promise.all([
      this.rawQuery<{ name: string; type: string; is_nullable: string; column_default: string | null }>(
        `SELECT column_name AS name, data_type AS type, is_nullable, column_default
         FROM information_schema.columns
         WHERE table_schema = $1 AND table_name = $2
         ORDER BY ordinal_position`,
        [schemaName, name],
      ),
      this.rawQuery<{ name: string }>(
        `SELECT kcu.column_name AS name
         FROM information_schema.table_constraints tc
         JOIN information_schema.key_column_usage kcu
           ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
          AND tc.table_name = kcu.table_name
         WHERE tc.constraint_type = 'PRIMARY KEY' AND tc.table_schema = $1 AND tc.table_name = $2
         ORDER BY kcu.ordinal_position`,
        [schemaName, name],
      ),
      this.rawQuery<{ column: string; ref_table: string; ref_column: string }>(
        `SELECT a.attname AS column, cl2.relname AS ref_table, a2.attname AS ref_column
         FROM pg_constraint con
         JOIN pg_class cl ON cl.oid = con.conrelid
         JOIN pg_namespace ns ON ns.oid = cl.relnamespace
         JOIN pg_class cl2 ON cl2.oid = con.confrelid
         CROSS JOIN LATERAL unnest(con.conkey, con.confkey) AS k(col, refcol)
         JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.col
         JOIN pg_attribute a2 ON a2.attrelid = con.confrelid AND a2.attnum = k.refcol
         WHERE con.contype = 'f' AND ns.nspname = $1 AND cl.relname = $2`,
        [schemaName, name],
      ),
    ]);
    return {
      table: name,
      schema: schemaName,
      columns: columns.map((c) => ({
        name: c.name,
        type: c.type,
        nullable: c.is_nullable === "YES",
        default: c.column_default ?? null,
      })),
      primaryKey: pk.map((p) => p.name),
      foreignKeys: fks.map((f) => ({ column: f.column, referencesTable: f.ref_table, referencesColumn: f.ref_column })),
    };
  }

  async estimateRowCounts(schemaName = "public"): Promise<Record<string, number>> {
    const rows = await this.rawQuery<{ table_name: string; estimate: string | number }>(
      `SELECT c.relname AS table_name, c.reltuples::bigint AS estimate
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = $1 AND c.relkind IN ('r', 'p')`,
      [schemaName],
    );
    const out: Record<string, number> = {};
    for (const r of rows) {
      const n = Number(r.estimate);
      if (Number.isFinite(n) && n >= 0) out[r.table_name] = n;
    }
    return out;
  }
```
Note: `listTables` in Postgres queries `information_schema.tables`, which matches the stub in the test.

- [ ] **Step 4: Implement MySQL**

Replace the stub in `src/db/mysql.ts` with:
```ts
  async describeTable(table: string, schemaName?: string): Promise<TableDescription> {
    const db = schemaName ?? this.defaultSchema;
    const name = await this.resolveTableName(table, db);
    const [columns, pk, fks] = await Promise.all([
      this.rawQuery<{ name: string; type: string; is_nullable: string; column_default: string | null }>(
        `SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS is_nullable, COLUMN_DEFAULT AS column_default
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
         ORDER BY ORDINAL_POSITION`,
        [db, name],
      ),
      this.rawQuery<{ name: string }>(
        `SELECT COLUMN_NAME AS name FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND CONSTRAINT_NAME = 'PRIMARY'
         ORDER BY ORDINAL_POSITION`,
        [db, name],
      ),
      this.rawQuery<{ column: string; ref_table: string; ref_column: string }>(
        `SELECT COLUMN_NAME AS \`column\`, REFERENCED_TABLE_NAME AS ref_table, REFERENCED_COLUMN_NAME AS ref_column
         FROM information_schema.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
        [db, name],
      ),
    ]);
    return {
      table: name,
      schema: db,
      columns: columns.map((c) => ({
        name: c.name,
        type: c.type,
        nullable: c.is_nullable === "YES",
        default: c.column_default ?? null,
      })),
      primaryKey: pk.map((p) => p.name),
      foreignKeys: fks.map((f) => ({ column: f.column, referencesTable: f.ref_table, referencesColumn: f.ref_column })),
    };
  }

  async estimateRowCounts(schemaName?: string): Promise<Record<string, number>> {
    const rows = await this.rawQuery<{ table_name: string; estimate: number | null }>(
      `SELECT TABLE_NAME AS table_name, TABLE_ROWS AS estimate FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'`,
      [schemaName ?? this.defaultSchema],
    );
    const out: Record<string, number> = {};
    for (const r of rows) {
      if (r.estimate !== null && Number.isFinite(Number(r.estimate))) out[r.table_name] = Number(r.estimate);
    }
    return out;
  }
```

- [ ] **Step 5: Implement SQLite**

Replace the stub in `src/db/sqlite.ts` with:
```ts
  async describeTable(table: string): Promise<TableDescription> {
    const name = await this.resolveTableName(table, "main");
    const columns = await this.rawQuery<{ name: string; type: string; notnull: number; dflt_value: string | null; pk: number }>(
      `SELECT name, type, "notnull", dflt_value, pk FROM pragma_table_info(?)`,
      [name],
    );
    const fks = await this.rawQuery<{ from: string; table: string; to: string | null }>(
      `SELECT "from", "table", "to" FROM pragma_foreign_key_list(?)`,
      [name],
    );
    return {
      table: name,
      schema: "main",
      columns: columns.map((c) => ({
        name: c.name,
        type: c.type || "TEXT",
        // SQLite reports INTEGER PRIMARY KEY as nullable; it is a rowid alias and never NULL.
        nullable: c.notnull === 0 && c.pk === 0,
        default: c.dflt_value ?? null,
      })),
      primaryKey: columns.filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name),
      foreignKeys: fks.map((f) => ({ column: f.from, referencesTable: f.table, referencesColumn: f.to ?? "" })),
    };
  }
```

- [ ] **Step 6: Run the tests**

Run: `pnpm test && pnpm lint`
Expected: all pass.

- [ ] **Step 7: Commit**

```bash
git add src/db src/__tests__/db-describe.test.ts src/__tests__/db-sqlite-real.test.ts
git commit -m "feat(db): describe tables with keys and expose row-count estimates"
```

---

### Task 8: Demo database generator

**Files:**
- Create: `src/demo/generate.ts`, `src/demo/index.ts`
- Test: `src/__tests__/demo.test.ts`

- [ ] **Step 1: Write the failing tests**

Create `src/__tests__/demo.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateDemoDatabase, DEMO_TABLES } from "../demo/generate.js";
import { ensureDemoDatabase } from "../demo/index.js";
import { openSqlite, type SqliteConnection } from "../db/sqlite-driver.js";

let dir: string;
let fileA: string;
let db: SqliteConnection;
let generationMs: number;

const one = (sql: string, ...params: unknown[]) => db.prepare(sql).all(...params)[0] as Record<string, number>;

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "chatdb-demo-"));
  fileA = join(dir, "a.sqlite");
  const t0 = Date.now();
  await generateDemoDatabase(fileA);
  generationMs = Date.now() - t0;
  db = await openSqlite(fileA, { readOnly: true });
});

afterAll(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

async function digest(file: string): Promise<string> {
  const conn = await openSqlite(file, { readOnly: true });
  const hash = createHash("sha256");
  for (const t of DEMO_TABLES) hash.update(JSON.stringify(conn.prepare(`SELECT * FROM ${t} ORDER BY id`).all()));
  conn.close();
  return hash.digest("hex");
}

describe("demo database", () => {
  it("is deterministic", async () => {
    const fileB = join(dir, "b.sqlite");
    await generateDemoDatabase(fileB);
    expect(await digest(fileB)).toBe(await digest(fileA));
  });

  it("is small and fast to generate", () => {
    expect(statSync(fileA).size).toBeLessThan(3 * 1024 * 1024);
    expect(generationMs).toBeLessThan(5000);
  });

  it("has all tables populated", () => {
    for (const t of DEMO_TABLES) expect(one(`SELECT COUNT(*) AS n FROM ${t}`).n).toBeGreaterThan(0);
  });

  const netRevenue = (from: string, to: string) =>
    one(
      `SELECT COALESCE(SUM(total_cents), 0) AS cents FROM orders
       WHERE status IN ('delivered', 'shipped') AND ordered_at >= ? AND ordered_at < ?`,
      from,
      to,
    ).cents;

  it("shows a revenue dip in March 2026 versus February and April", () => {
    const feb = netRevenue("2026-02-01", "2026-03-01");
    const mar = netRevenue("2026-03-01", "2026-04-01");
    const apr = netRevenue("2026-04-01", "2026-05-01");
    expect(mar).toBeLessThan(feb);
    expect(mar).toBeLessThan(apr);
  });

  it("shows a West refund spike for shipping delays in March 2026", () => {
    const march = one(
      `SELECT COUNT(*) AS n FROM refunds r JOIN orders o ON o.id = r.order_id
       WHERE r.reason = 'shipping_delay' AND o.region = 'West' AND o.ordered_at >= '2026-03-01' AND o.ordered_at < '2026-04-01'`,
    ).n;
    const february = one(
      `SELECT COUNT(*) AS n FROM refunds r JOIN orders o ON o.id = r.order_id
       WHERE r.reason = 'shipping_delay' AND o.ordered_at >= '2026-02-01' AND o.ordered_at < '2026-03-01'`,
    ).n;
    // About 400 March orders, ~30% West, 40% kept during the outage, 45% of those refunded, so ~20 expected.
    expect(march).toBeGreaterThan(10);
    expect(february).toBe(0);
  });

  it("never sells the Cold Brew Kit before its launch", () => {
    const early = one(
      `SELECT COUNT(*) AS n FROM order_items i JOIN orders o ON o.id = i.order_id JOIN products p ON p.id = i.product_id
       WHERE p.name = 'Cold Brew Kit' AND o.ordered_at < '2025-09-01'`,
    ).n;
    const after = one(
      `SELECT COUNT(*) AS n FROM order_items i JOIN orders o ON o.id = i.order_id JOIN products p ON p.id = i.product_id
       WHERE p.name = 'Cold Brew Kit' AND o.ordered_at >= '2025-09-01'`,
    ).n;
    expect(early).toBe(0);
    expect(after).toBeGreaterThan(100);
  });

  it("peaks in Q4", () => {
    expect(netRevenue("2025-10-01", "2026-01-01")).toBeGreaterThan(netRevenue("2025-07-01", "2025-10-01"));
  });

  it("retains recent paid_social customers worse than organic ones", () => {
    const repeatRate = (channel: string) =>
      one(
        `SELECT AVG(n > 1) * 1.0 AS rate FROM (
           SELECT c.id, COUNT(o.id) AS n FROM customers c LEFT JOIN orders o ON o.customer_id = c.id
           WHERE c.acquisition_channel = ? AND c.signed_up_on BETWEEN '2025-06-01' AND '2026-03-01'
           GROUP BY c.id)`,
        channel,
      ).rate;
    expect(repeatRate("paid_social")).toBeLessThan(repeatRate("organic") * 0.6);
  });

  it("ensureDemoDatabase caches the file in CHATDB_CACHE_DIR", async () => {
    const cache = join(dir, "cache");
    process.env.CHATDB_CACHE_DIR = cache;
    try {
      const path = await ensureDemoDatabase();
      expect(path).toBe(join(cache, "demo-v1.sqlite"));
      expect(existsSync(path)).toBe(true);
      const mtime = statSync(path).mtimeMs;
      expect(await ensureDemoDatabase()).toBe(path);
      expect(statSync(path).mtimeMs).toBe(mtime);
    } finally {
      delete process.env.CHATDB_CACHE_DIR;
    }
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/__tests__/demo.test.ts`
Expected: FAIL. The module does not exist.

- [ ] **Step 3: Create `src/demo/generate.ts`**

```ts
import { existsSync, rmSync } from "node:fs";
import { openSqlite, type SqliteDriverName } from "../db/sqlite-driver.js";

/** Bump when the generated data changes, so cached files are regenerated. */
export const DEMO_VERSION = 1;

export const DEMO_TABLES = [
  "categories", "products", "customers", "orders", "order_items", "reviews", "refunds", "web_events",
] as const;

const DAY = 86_400_000;
const START = Date.UTC(2024, 10, 1); // 2024-11-01
const DAYS = 730; // through 2026-10-31
const LAUNCH_COLD_BREW = Date.UTC(2025, 8, 1);
const OUTAGE_START = Date.UTC(2026, 2, 1);
const OUTAGE_END = Date.UTC(2026, 3, 1);
const PAID_SOCIAL_CHURN_FROM = Date.UTC(2025, 5, 1);

const SCHEMA = `
CREATE TABLE categories (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  category_id INTEGER NOT NULL REFERENCES categories(id),
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  launched_on TEXT NOT NULL
);
CREATE TABLE customers (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  region TEXT NOT NULL,
  acquisition_channel TEXT NOT NULL,
  signed_up_on TEXT NOT NULL
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  ordered_at TEXT NOT NULL,
  status TEXT NOT NULL,
  region TEXT NOT NULL,
  total_cents INTEGER NOT NULL
);
CREATE TABLE order_items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  quantity INTEGER NOT NULL,
  unit_price_cents INTEGER NOT NULL
);
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY,
  product_id INTEGER NOT NULL REFERENCES products(id),
  customer_id INTEGER NOT NULL REFERENCES customers(id),
  rating INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE refunds (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id),
  amount_cents INTEGER NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE web_events (
  id INTEGER PRIMARY KEY,
  customer_id INTEGER REFERENCES customers(id),
  event_type TEXT NOT NULL,
  occurred_at TEXT NOT NULL
);
`;

const CATEGORIES = ["Coffee Beans", "Brewing Gear", "Accessories", "Subscriptions"];

// [name, category id, price in cents, launch date (ms), popularity weight]
const PRODUCTS: Array<[string, number, number, number, number]> = [
  ["House Blend 1kg", 1, 2400, START, 10],
  ["Ethiopia Yirgacheffe 500g", 1, 1900, START, 6],
  ["Colombia Huila 500g", 1, 1700, START, 6],
  ["Decaf Swiss Water 500g", 1, 1600, START, 3],
  ["Espresso Roast 1kg", 1, 2600, START, 8],
  ["Pour-Over Kettle", 2, 5900, START, 2],
  ["French Press 1L", 2, 3400, START, 3],
  ["Burr Grinder", 2, 12900, START, 1.5],
  ["Cold Brew Kit", 2, 4500, LAUNCH_COLD_BREW, 6],
  ["Ceramic Mug", 3, 1400, START, 4],
  ["Paper Filters (100)", 3, 600, START, 5],
  ["Travel Tumbler", 3, 2900, START, 3],
  ["Monthly Beans Subscription", 4, 2200, START, 4],
];

const FIRST = ["Ada", "Grace", "Alan", "Linus", "Margaret", "Ken", "Barbara", "Dennis", "Frances", "Edsger",
  "Radia", "Guido", "Katherine", "Tim", "Hedy", "John", "Sophie", "Yukihiro", "Anita", "Bjarne"];
const LAST = ["Lovelace", "Hopper", "Turing", "Torvalds", "Hamilton", "Thompson", "Liskov", "Ritchie", "Allen",
  "Dijkstra", "Perlman", "Rossum", "Johnson", "Berners", "Lamarr", "McCarthy", "Wilson", "Matsumoto", "Borg", "Stroustrup"];
const REGIONS: Array<[string, number]> = [["West", 0.3], ["Central", 0.2], ["East", 0.3], ["South", 0.2]];
const CHANNELS: Array<[string, number]> = [["organic", 0.4], ["referral", 0.2], ["paid_social", 0.25], ["email", 0.15]];
const NORMAL_REFUND_REASONS = ["damaged", "wrong_item", "changed_mind"];

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const ts = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ");
const date = (ms: number) => new Date(ms).toISOString().slice(0, 10);

function pickWeighted<T>(rng: () => number, items: Array<[T, number]>): T {
  const total = items.reduce((s, [, w]) => s + w, 0);
  let r = rng() * total;
  for (const [item, w] of items) {
    r -= w;
    if (r <= 0) return item;
  }
  return items[items.length - 1][0];
}

interface Customer {
  id: number;
  signup: number; // day index
  region: string;
  channel: string;
  weight: number;
  activeUntil: number; // day index
}

/** Write the "Brewline Coffee Co." demo store to `path` (overwrites). Deterministic. */
export async function generateDemoDatabase(path: string, options: { driver?: SqliteDriverName } = {}): Promise<void> {
  if (existsSync(path)) rmSync(path);
  const rng = mulberry32(42);
  const db = await openSqlite(path, { readOnly: false, driver: options.driver });

  try {
    db.exec(SCHEMA);
    db.exec("BEGIN");

    const insCategory = db.prepare("INSERT INTO categories (id, name) VALUES (?, ?)");
    CATEGORIES.forEach((name, i) => insCategory.run(i + 1, name));

    const insProduct = db.prepare(
      "INSERT INTO products (id, category_id, name, price_cents, launched_on) VALUES (?, ?, ?, ?, ?)",
    );
    PRODUCTS.forEach(([name, cat, price, launch], i) => insProduct.run(i + 1, cat, name, price, date(launch)));

    // Customers sorted by signup day so the eligible set on any day is a prefix.
    const signups = Array.from({ length: 2400 }, () => Math.floor(Math.pow(rng(), 0.85) * (DAYS - 10))).sort(
      (a, b) => a - b,
    );
    const churnFrom = Math.floor((PAID_SOCIAL_CHURN_FROM - START) / DAY);
    const customers: Customer[] = signups.map((signup, i) => {
      const channel = pickWeighted(rng, CHANNELS);
      let activeUntil = Number.POSITIVE_INFINITY;
      if (channel === "paid_social" && signup >= churnFrom) activeUntil = signup + 20 + Math.floor(rng() * 90);
      else if (rng() < 0.15) activeUntil = signup + 60 + Math.floor(rng() * 500);
      return {
        id: i + 1,
        signup,
        region: pickWeighted(rng, REGIONS),
        channel,
        weight: rng() < 0.02 ? 15 : 0.5 + rng(),
        activeUntil,
      };
    });
    const cumulative: number[] = [];
    customers.reduce((sum, c, i) => (cumulative[i] = sum + c.weight), 0);

    const insCustomer = db.prepare(
      "INSERT INTO customers (id, name, email, region, acquisition_channel, signed_up_on) VALUES (?, ?, ?, ?, ?, ?)",
    );
    for (const c of customers) {
      const first = FIRST[Math.floor(rng() * FIRST.length)];
      const last = LAST[Math.floor(rng() * LAST.length)];
      const email = `${first}.${last}.${c.id}@example.com`.toLowerCase();
      insCustomer.run(c.id, `${first} ${last}`, email, c.region, c.channel, date(START + c.signup * DAY));
    }

    const insOrder = db.prepare(
      "INSERT INTO orders (id, customer_id, ordered_at, status, region, total_cents) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const insItem = db.prepare(
      "INSERT INTO order_items (id, order_id, product_id, quantity, unit_price_cents) VALUES (?, ?, ?, ?, ?)",
    );
    const insReview = db.prepare(
      "INSERT INTO reviews (id, product_id, customer_id, rating, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    const insRefund = db.prepare(
      "INSERT INTO refunds (id, order_id, amount_cents, reason, created_at) VALUES (?, ?, ?, ?, ?)",
    );
    const insEvent = db.prepare(
      "INSERT INTO web_events (id, customer_id, event_type, occurred_at) VALUES (?, ?, ?, ?)",
    );

    const end = START + DAYS * DAY;
    let orderId = 0;
    let itemId = 0;
    let reviewId = 0;
    let refundId = 0;
    let eventId = 0;
    let eligible = 0;

    const pickCustomer = (): Customer => {
      const r = rng() * cumulative[eligible - 1];
      let lo = 0;
      let hi = eligible - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (cumulative[mid] < r) lo = mid + 1;
        else hi = mid;
      }
      return customers[lo];
    };

    for (let d = 0; d < DAYS; d++) {
      const dayStart = START + d * DAY;
      while (eligible < customers.length && customers[eligible].signup <= d) eligible++;
      if (eligible === 0) continue;

      const month = new Date(dayStart).getUTCMonth();
      const weekday = new Date(dayStart).getUTCDay();
      const season = month === 10 ? 1.35 : month === 11 ? 1.7 : month === 0 ? 0.85 : 1;
      const weekend = weekday === 0 || weekday === 6 ? 1.15 : 1;
      const rate = 10 * (1 + (0.5 * d) / DAYS) * season * weekend;
      const count = Math.floor(rate + rng());
      const inOutage = dayStart >= OUTAGE_START && dayStart < OUTAGE_END;

      for (let k = 0; k < count; k++) {
        let customer = pickCustomer();
        for (let retry = 0; retry < 3 && customer.activeUntil < d; retry++) customer = pickCustomer();
        if (customer.activeUntil < d) continue;
        if (inOutage && customer.region === "West" && rng() < 0.6) continue; // lost demand

        const at = dayStart + Math.floor(rng() * DAY);
        const available = PRODUCTS.map((p, i) => [i + 1, p[3] <= at ? p[4] : 0] as [number, number]).filter(
          ([, w]) => w > 0,
        );
        const lines = 1 + Math.floor(Math.pow(rng(), 2) * 4);
        orderId++;
        let total = 0;
        let firstProduct = 0;
        for (let l = 0; l < lines; l++) {
          const productId = pickWeighted(rng, available);
          const price = PRODUCTS[productId - 1][2];
          const qty = rng() < 0.2 ? 2 : 1;
          total += price * qty;
          if (l === 0) firstProduct = productId;
          insItem.run(++itemId, orderId, productId, qty, price);
        }

        let status = "delivered";
        let refundReason: string | null = null;
        if (inOutage && customer.region === "West" && rng() < 0.45) {
          status = "refunded";
          refundReason = "shipping_delay";
        } else if (rng() < 0.03) {
          status = "refunded";
          refundReason = NORMAL_REFUND_REASONS[Math.floor(rng() * NORMAL_REFUND_REASONS.length)];
        } else if (rng() < 0.05) {
          status = "cancelled";
        } else if (end - at < 5 * DAY) {
          status = "shipped";
        }
        insOrder.run(orderId, customer.id, ts(at), status, customer.region, total);

        if (refundReason) {
          const refundAt = Math.min(at + (3 + Math.floor(rng() * 8)) * DAY, end - 1);
          insRefund.run(++refundId, orderId, total, refundReason, ts(refundAt));
        }

        const reviewChance = refundReason === "shipping_delay" ? 0.5 : status === "delivered" ? 0.15 : 0;
        if (rng() < reviewChance) {
          const rating =
            refundReason === "shipping_delay"
              ? 1 + Math.floor(rng() * 2)
              : firstProduct === 9
                ? 4 + Math.floor(rng() * 2)
                : 3 + Math.floor(rng() * 3);
          insReview.run(++reviewId, firstProduct, customer.id, rating, ts(Math.min(at + 7 * DAY, end - 1)));
        }

        // Sampled funnel events for this order (same day, before the order time).
        for (const type of ["page_view", "add_to_cart", "checkout"]) {
          if (rng() < 0.35) insEvent.run(++eventId, customer.id, type, ts(at - Math.floor(rng() * 3_600_000)));
        }
      }

      // Anonymous browsing and abandoned carts.
      for (let k = 0; k < 6; k++) insEvent.run(++eventId, null, "page_view", ts(dayStart + Math.floor(rng() * DAY)));
      for (let k = 0; k < 3; k++) {
        insEvent.run(++eventId, pickCustomer().id, "add_to_cart", ts(dayStart + Math.floor(rng() * DAY)));
      }
    }

    db.exec("COMMIT");
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // Ignore: the transaction may not have started.
    }
    throw err;
  } finally {
    db.close();
  }
}
```

- [ ] **Step 4: Create `src/demo/index.ts`**

```ts
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEMO_VERSION, generateDemoDatabase } from "./generate.js";

export { DEMO_VERSION, DEMO_TABLES, generateDemoDatabase } from "./generate.js";

function cacheDir(): string {
  if (process.env.CHATDB_CACHE_DIR) return process.env.CHATDB_CACHE_DIR;
  return join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "chatdb");
}

/** Return the path of the demo database, generating it on first use. */
export async function ensureDemoDatabase(): Promise<string> {
  const dir = cacheDir();
  const file = join(dir, `demo-v${DEMO_VERSION}.sqlite`);
  if (existsSync(file)) return file;

  mkdirSync(dir, { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    await generateDemoDatabase(tmp);
    renameSync(tmp, file); // atomic: concurrent starts never see a half-written file
  } finally {
    if (existsSync(tmp)) rmSync(tmp);
  }
  return file;
}
```

- [ ] **Step 5: Run the tests**

Run: `pnpm vitest run src/__tests__/demo.test.ts`
Expected: PASS. If the size test fails, lower the base `rate` from `10` to `8` in `generate.ts`. If a pattern test fails, strengthen that pattern's constant (for example, the outage skip rate `0.6` → `0.7`). Re-run until it is green, and don't weaken the assertions.

- [ ] **Step 6: Commit**

```bash
git add src/demo src/__tests__/demo.test.ts
git commit -m "feat(demo): add deterministic coffee-store demo database"
```

---

### Task 9: MCP result formatting

**Files:**
- Create: `src/mcp/format.ts`
- Test: `src/__tests__/mcp-format.test.ts`

- [ ] **Step 1: Write the failing tests**

```ts
import { describe, it, expect } from "vitest";
import { formatRows } from "../mcp/format.js";

describe("formatRows", () => {
  it("renders a markdown table", () => {
    const out = formatRows(["id", "name"], [{ id: 1, name: "Ada" }, { id: 2, name: null }]);
    expect(out.text).toBe("| id | name |\n| --- | --- |\n| 1 | Ada |\n| 2 | NULL |");
    expect(out.shownRows).toBe(2);
    expect(out.truncated).toBe(false);
  });

  it("escapes pipes and flattens newlines", () => {
    const out = formatRows(["v"], [{ v: "a|b\nc" }]);
    expect(out.text.split("\n")[2]).toBe("| a\\|b c |");
  });

  it("formats dates, bigints, buffers and objects", () => {
    const out = formatRows(["d", "b", "buf", "o"], [{
      d: new Date("2026-01-02T03:04:05Z"), b: 10n, buf: Buffer.from("abc"), o: { k: 1 },
    }]);
    expect(out.text).toContain("| 2026-01-02T03:04:05.000Z | 10 | <3 bytes> | {\"k\":1} |");
  });

  it("truncates long cells", () => {
    const out = formatRows(["v"], [{ v: "x".repeat(300) }], { maxCellChars: 10 });
    expect(out.text).toContain(`| ${"x".repeat(10)}… |`);
  });

  it("stops adding rows when the byte budget is exhausted", () => {
    const rows = Array.from({ length: 1000 }, (_, i) => ({ i, pad: "y".repeat(50) }));
    const out = formatRows(["i", "pad"], rows, { maxBytes: 2000 });
    expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(2000);
    expect(out.shownRows).toBeLessThan(1000);
    expect(out.truncated).toBe(true);
  });

  it("handles empty results", () => {
    expect(formatRows(["a"], []).text).toBe("| a |\n| --- |\n(no rows)");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/__tests__/mcp-format.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `src/mcp/format.ts`**

```ts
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
```

- [ ] **Step 4: Run the tests**

Run: `pnpm vitest run src/__tests__/mcp-format.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/mcp/format.ts src/__tests__/mcp-format.test.ts
git commit -m "feat(mcp): format query results as size-capped markdown tables"
```

---

### Task 10: MCP server

**Files:**
- Create: `src/version.ts`, `src/mcp/server.ts`, `src/mcp/index.ts`
- Test: `src/__tests__/mcp-server.test.ts`

- [ ] **Step 1: Create `src/version.ts`**

```ts
declare const __CHATDB_VERSION__: string | undefined;

/** Package version, injected by tsup at build time ("dev" when running from source). */
export const VERSION: string = typeof __CHATDB_VERSION__ === "string" ? __CHATDB_VERSION__ : "dev";
```

- [ ] **Step 2: Write the failing tests**

Create `src/__tests__/mcp-server.test.ts`:
```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { openSqlite } from "../db/sqlite-driver.js";
import { SQLiteAdapter } from "../db/sqlite.js";
import { createChatDBMcpServer } from "../mcp/server.js";

let dir: string;
let adapter: SQLiteAdapter;
let client: Client;

async function connect(options: { maxRows?: number } = {}) {
  const server = createChatDBMcpServer({ adapter, ...options });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const c = new Client({ name: "test", version: "0.0.0" });
  await c.connect(clientTransport);
  return c;
}

const textOf = (result: any): string => result.content.map((c: any) => c.text).join("\n");

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "chatdb-mcp-"));
  const file = join(dir, "shop.sqlite");
  const conn = await openSqlite(file, { readOnly: false, driver: "node:sqlite" });
  conn.exec(`
    CREATE TABLE customers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE orders (id INTEGER PRIMARY KEY, customer_id INTEGER NOT NULL REFERENCES customers(id), total INTEGER NOT NULL);
  `);
  const insC = conn.prepare("INSERT INTO customers (id, name) VALUES (?, ?)");
  const insO = conn.prepare("INSERT INTO orders (id, customer_id, total) VALUES (?, ?, ?)");
  for (let i = 1; i <= 3; i++) insC.run(i, `Customer ${i}`);
  for (let i = 1; i <= 20; i++) insO.run(i, (i % 3) + 1, i * 100);
  conn.close();
  adapter = new SQLiteAdapter(file);
  client = await connect();
});

afterAll(async () => {
  await client.close();
  await adapter.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("ChatDB MCP server", () => {
  it("exposes four read-only tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["describe_table", "list_schemas", "list_tables", "run_sql"]);
    for (const t of tools) expect(t.annotations?.readOnlyHint).toBe(true);
  });

  it("list_schemas marks the default", async () => {
    expect(textOf(await client.callTool({ name: "list_schemas", arguments: {} }))).toBe("- main (default)");
  });

  it("list_tables lists tables", async () => {
    const text = textOf(await client.callTool({ name: "list_tables", arguments: {} }));
    expect(text).toContain("- customers");
    expect(text).toContain("- orders");
  });

  it("describe_table shows keys and sample rows", async () => {
    const text = textOf(await client.callTool({ name: "describe_table", arguments: { table: "orders" } }));
    expect(text).toContain("Table main.orders");
    expect(text).toContain("- id INTEGER NOT NULL [PK]");
    expect(text).toContain("- customer_id INTEGER NOT NULL → customers.id");
    expect(text).toContain("Sample rows:");
    expect(text).toContain("| id | customer_id | total |");
  });

  it("describe_table reports unknown tables as errors", async () => {
    const result: any = await client.callTool({ name: "describe_table", arguments: { table: "nope" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("not found");
  });

  it("run_sql returns a table and a footer", async () => {
    const text = textOf(await client.callTool({
      name: "run_sql",
      arguments: { sql: "SELECT customer_id, SUM(total) AS revenue FROM orders GROUP BY 1 ORDER BY 1" },
    }));
    expect(text).toContain("| customer_id | revenue |");
    expect(text).toMatch(/3 row\(s\) shown · truncated: no · \d+ ms/);
  });

  it("run_sql truncates at maxRows and says so", async () => {
    const small = await connect({ maxRows: 5 });
    const text = textOf(await small.callTool({ name: "run_sql", arguments: { sql: "SELECT * FROM orders" } }));
    expect(text).toMatch(/5 row\(s\) shown · truncated: yes/);
    expect(text).toContain("More rows exist");
    await small.close();
  });

  it("run_sql rejects writes before touching the database", async () => {
    const result: any = await client.callTool({ name: "run_sql", arguments: { sql: "DELETE FROM orders" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Rejected");
  });

  it("run_sql reports database errors", async () => {
    const result: any = await client.callTool({ name: "run_sql", arguments: { sql: "SELECT * FROM missing_table" } });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("Query failed");
  });

  it("serves the schema resource", async () => {
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain("chatdb://schema/main");
    const res = await client.readResource({ uri: "chatdb://schema/main" });
    expect((res.contents[0] as any).text).toContain("orders(id INTEGER, customer_id INTEGER, total INTEGER)");
  });

  it("serves the explore-database prompt", async () => {
    const prompt = await client.getPrompt({ name: "explore-database" });
    expect((prompt.messages[0].content as any).text).toContain("list_tables");
  });
});
```

- [ ] **Step 3: Run the tests to verify they fail**

Run: `pnpm vitest run src/__tests__/mcp-server.test.ts`
Expected: FAIL (`../mcp/server.js` missing).

- [ ] **Step 4: Implement `src/mcp/server.ts`**

```ts
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { quoteIdent } from "../db/base.js";
import type { DatabaseAdapter } from "../db/types.js";
import { ensureLimit, validateSQL } from "../guard/sql-guard.js";
import { VERSION } from "../version.js";
import { formatRows } from "./format.js";

export interface ChatDBMcpServerOptions {
  adapter: DatabaseAdapter;
  /** Default schema. Default: the adapter's default schema. */
  schema?: string;
  /** Max rows returned by run_sql. Default: 500 */
  maxRows?: number;
  /** Per-query timeout in milliseconds. Default: 10000 */
  timeoutMs?: number;
  /** Max bytes of a tool response. Default: 40000 */
  maxResponseBytes?: number;
}

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

const ok = (text: string): ToolResult => ({ content: [{ type: "text", text }] });
const fail = (text: string): ToolResult => ({ content: [{ type: "text", text }], isError: true });
const message = (err: unknown) => (err instanceof Error ? err.message : String(err));
const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;

const EXPLORE_PROMPT = `Explore the connected database and brief me on it.

1. Call list_tables, then describe_table on the 5-8 tables that look central (orders, users, events, payments, ...).
2. Infer the business domain and the main entities and how they relate.
3. Run a few cheap aggregate queries with run_sql (row counts, date ranges, top categories) to ground your summary in real numbers.
4. Propose 8 high-value questions this data can answer. For each, include the SQL you would run.

Keep queries aggregated and small; never pull thousands of raw rows.`;

export function createChatDBMcpServer(options: ChatDBMcpServerOptions): McpServer {
  const { adapter } = options;
  const defaultSchema = options.schema ?? adapter.defaultSchema;
  const maxRows = options.maxRows ?? 500;
  const timeoutMs = options.timeoutMs ?? 10_000;
  const maxBytes = options.maxResponseBytes ?? 40_000;

  const server = new McpServer(
    { name: "chatdb", version: VERSION },
    {
      instructions:
        `Read-only access to a ${adapter.dialect} database (default schema: ${defaultSchema}). ` +
        `Start with list_tables and describe_table, then answer questions with run_sql. ` +
        `Every query runs in a read-only transaction with a ${timeoutMs} ms timeout and returns at most ${maxRows} rows. ` +
        `Prefer aggregates (COUNT, SUM, GROUP BY) over pulling raw rows.`,
    },
  );

  server.registerTool(
    "list_schemas",
    {
      title: "List schemas",
      description: "List the schemas (PostgreSQL), databases (MySQL) or 'main' (SQLite) that can be queried.",
      inputSchema: {},
      annotations: READ_ONLY,
    },
    async () => {
      try {
        const schemas = await adapter.listSchemas();
        if (schemas.length === 0) return ok("(no schemas)");
        return ok(schemas.map((s) => `- ${s}${s === defaultSchema ? " (default)" : ""}`).join("\n"));
      } catch (err) {
        return fail(`Could not list schemas: ${message(err)}`);
      }
    },
  );

  server.registerTool(
    "list_tables",
    {
      title: "List tables",
      description: "List the tables in a schema, with approximate row counts where the database provides them cheaply.",
      inputSchema: { schema: z.string().optional().describe(`Schema name. Default: ${defaultSchema}`) },
      annotations: READ_ONLY,
    },
    async ({ schema }) => {
      const target = schema ?? defaultSchema;
      try {
        const [tables, estimates] = await Promise.all([
          adapter.listTables(target),
          adapter.estimateRowCounts(target).catch(() => ({}) as Record<string, number>),
        ]);
        if (tables.length === 0) return ok(`No tables found in schema "${target}".`);
        const lines = tables.map((t) =>
          estimates[t] !== undefined ? `- ${t} (~${estimates[t].toLocaleString("en-US")} rows)` : `- ${t}`,
        );
        return ok(`Tables in ${target}:\n${lines.join("\n")}`);
      } catch (err) {
        return fail(`Could not list tables: ${message(err)}`);
      }
    },
  );

  server.registerTool(
    "describe_table",
    {
      title: "Describe table",
      description: "Show a table's columns, types, primary key, foreign keys and 3 sample rows.",
      inputSchema: {
        table: z.string().describe("Table name"),
        schema: z.string().optional().describe(`Schema name. Default: ${defaultSchema}`),
      },
      annotations: READ_ONLY,
    },
    async ({ table, schema }) => {
      const target = schema ?? defaultSchema;
      try {
        const d = await adapter.describeTable(table, target);
        const fkByColumn = new Map(d.foreignKeys.map((fk) => [fk.column, fk]));
        const columnLines = d.columns.map((c) => {
          const parts = [`- ${c.name} ${c.type}`];
          if (!c.nullable) parts.push("NOT NULL");
          if (c.default !== null) parts.push(`DEFAULT ${c.default}`);
          if (d.primaryKey.includes(c.name)) parts.push("[PK]");
          const fk = fkByColumn.get(c.name);
          if (fk) parts.push(`→ ${fk.referencesTable}.${fk.referencesColumn}`);
          return parts.join(" ");
        });
        const sample = await adapter.execute(
          `SELECT * FROM ${quoteIdent(adapter.dialect, d.table)} LIMIT 3`,
          target,
          { readOnly: true, timeoutMs },
        );
        const sampleText = formatRows(sample.columns, sample.rows, { maxBytes: Math.floor(maxBytes / 2) }).text;
        return ok(
          [
            `Table ${d.schema}.${d.table}`,
            "",
            "Columns:",
            ...columnLines,
            "",
            `Primary key: ${d.primaryKey.length ? `(${d.primaryKey.join(", ")})` : "none"}`,
            "",
            "Sample rows:",
            sampleText,
          ].join("\n"),
        );
      } catch (err) {
        return fail(message(err));
      }
    },
  );

  server.registerTool(
    "run_sql",
    {
      title: "Run read-only SQL",
      description:
        `Run one read-only SELECT/WITH statement in ${adapter.dialect} syntax. ` +
        `Results are capped at ${maxRows} rows and returned as a markdown table.`,
      inputSchema: {
        sql: z.string().describe("A single SELECT or WITH statement"),
        schema: z.string().optional().describe(`Schema name. Default: ${defaultSchema}`),
      },
      annotations: READ_ONLY,
    },
    async ({ sql, schema }) => {
      const target = schema ?? defaultSchema;
      const check = validateSQL(sql, { dialect: adapter.dialect });
      if (!check.valid) {
        return fail(`Rejected: ${check.error} Only a single read-only SELECT or WITH statement is allowed.`);
      }
      // Ask for one extra row so we can tell the model that more rows exist.
      const limited = ensureLimit(sql, maxRows + 1, adapter.dialect);
      const started = Date.now();
      try {
        const result = await adapter.execute(limited, target, { readOnly: true, timeoutMs });
        const more = result.rows.length > maxRows;
        const rows = more ? result.rows.slice(0, maxRows) : result.rows;
        const formatted = formatRows(result.columns, rows, { maxBytes });
        const truncated = more || formatted.truncated;
        const footer = `${formatted.shownRows} row(s) shown · truncated: ${truncated ? "yes" : "no"} · ${Date.now() - started} ms`;
        const hint = truncated ? "\nMore rows exist. Aggregate, filter, or page with LIMIT/OFFSET." : "";
        return ok(`${formatted.text}\n\n${footer}${hint}`);
      } catch (err) {
        return fail(`Query failed: ${message(err)}`);
      }
    },
  );

  server.registerResource(
    "schema",
    new ResourceTemplate("chatdb://schema/{schema}", {
      list: async () => ({
        resources: (await adapter.listSchemas()).map((s) => ({
          uri: `chatdb://schema/${encodeURIComponent(s)}`,
          name: `Schema ${s}`,
          mimeType: "text/plain",
        })),
      }),
    }),
    {
      title: "Database schema",
      description: "Compact schema: one line per table with its columns and types.",
      mimeType: "text/plain",
    },
    async (uri, variables) => {
      const raw = variables.schema;
      const schemaName = decodeURIComponent(Array.isArray(raw) ? raw[0] : raw);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: await adapter.getSchemaText(schemaName) }] };
    },
  );

  server.registerPrompt(
    "explore-database",
    {
      title: "Explore this database",
      description: "Map the database, infer the business domain, and propose high-value questions with SQL.",
    },
    () => ({ messages: [{ role: "user", content: { type: "text", text: EXPLORE_PROMPT } }] }),
  );

  return server;
}
```

- [ ] **Step 5: Create `src/mcp/index.ts`**

```ts
export { createChatDBMcpServer, type ChatDBMcpServerOptions } from "./server.js";
export { formatRows, type FormatOptions, type FormattedRows } from "./format.js";
```

- [ ] **Step 6: Run the tests**

Run: `pnpm vitest run src/__tests__/mcp-server.test.ts && pnpm lint`
Expected: PASS and clean. If the SDK's `registerTool` callback type rejects `inputSchema: {}`, keep `{}`. The SDK accepts an empty Zod raw shape. Check the installed version's signature in `node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.d.ts` and adapt only the typing, not the behavior.

- [ ] **Step 7: Commit**

```bash
git add src/version.ts src/mcp src/__tests__/mcp-server.test.ts
git commit -m "feat(mcp): add read-only mcp server with schema tools, resource and prompt"
```

---

### Task 11: CLI `mcp` subcommand, `--demo`, build entries

**Files:**
- Create: `src/mcp/cli.ts`
- Modify: `src/cli/index.ts`, `src/cli/output.ts`, `tsup.config.ts`, `package.json` (SDK), `src/index.ts`
- Test: `src/__tests__/mcp-cli.test.ts`

- [ ] **Step 1: Write the failing tests for argument handling**

```ts
import { describe, it, expect } from "vitest";
import { parseMcpArgs, redactUrl } from "../mcp/cli.js";

describe("parseMcpArgs", () => {
  it("reads flags with defaults", () => {
    expect(parseMcpArgs(["--db", "./x.sqlite"], {})).toEqual({
      database: "./x.sqlite", demo: false, schema: undefined, maxRows: 500, timeoutMs: 10_000, help: false,
    });
  });

  it("falls back to CHATDB_DATABASE_URL then DATABASE_URL", () => {
    expect(parseMcpArgs([], { DATABASE_URL: "postgres://a/b" }).database).toBe("postgres://a/b");
    expect(parseMcpArgs([], { CHATDB_DATABASE_URL: "mysql://c/d", DATABASE_URL: "postgres://a/b" }).database)
      .toBe("mysql://c/d");
  });

  it("parses numeric options and rejects bad ones", () => {
    expect(parseMcpArgs(["--demo", "--max-rows", "50", "--timeout", "2000"], {})).toMatchObject({
      demo: true, maxRows: 50, timeoutMs: 2000,
    });
    expect(() => parseMcpArgs(["--max-rows", "zero"], {})).toThrow(/--max-rows/);
  });
});

describe("redactUrl", () => {
  it("hides passwords", () => {
    expect(redactUrl("postgresql://user:secret@host:5432/db")).toBe("postgresql://user:***@host:5432/db");
    expect(redactUrl("./file.sqlite")).toBe("./file.sqlite");
  });
});
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `pnpm vitest run src/__tests__/mcp-cli.test.ts`
Expected: FAIL (module missing).

- [ ] **Step 3: Implement `src/mcp/cli.ts`**

```ts
import { parseArgs } from "node:util";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { resolveDatabaseAdapter } from "../db/registry.js";
import { ensureDemoDatabase } from "../demo/index.js";
import { VERSION } from "../version.js";
import { createChatDBMcpServer } from "./server.js";

export interface McpCliOptions {
  database?: string;
  demo: boolean;
  schema?: string;
  maxRows: number;
  timeoutMs: number;
  help: boolean;
}

function positiveInt(value: string | undefined, flag: string, fallback: number): number {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n <= 0) throw new Error(`${flag} must be a positive integer, got "${value}"`);
  return n;
}

export function parseMcpArgs(argv: string[], env: Record<string, string | undefined>): McpCliOptions {
  const { values } = parseArgs({
    args: argv,
    options: {
      db: { type: "string", short: "d" },
      database: { type: "string" },
      demo: { type: "boolean" },
      schema: { type: "string", short: "s" },
      "max-rows": { type: "string" },
      timeout: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
    strict: true,
  });
  return {
    database: values.db ?? values.database ?? env.CHATDB_DATABASE_URL ?? env.DATABASE_URL,
    demo: values.demo ?? false,
    schema: values.schema,
    maxRows: positiveInt(values["max-rows"], "--max-rows", 500),
    timeoutMs: positiveInt(values.timeout, "--timeout", 10_000),
    help: values.help ?? false,
  };
}

export function redactUrl(url: string): string {
  return url.replace(/\/\/([^:@/]+):([^@/]+)@/, "//$1:***@");
}

export function printMcpHelp(): void {
  console.log(`
chatdb mcp - read-only MCP server for your database (stdio)

USAGE:
  chatdb mcp --demo
  chatdb mcp --db <url>

OPTIONS:
  -d, --db <url>          Database URL (postgresql://, mysql://, or a SQLite file path)
      --demo              Use the bundled demo store (generated on first run)
  -s, --schema <name>     Default schema
      --max-rows <n>      Max rows per query (default: 500)
      --timeout <ms>      Per-query timeout in ms (default: 10000)
  -h, --help              Show this help

ENVIRONMENT:
  CHATDB_DATABASE_URL / DATABASE_URL   Used when --db is not given

CLIENT SETUP:
  claude mcp add chatdb -- npx -y @tiveor/chatdb mcp --demo
`);
}

/** Entry point for `chatdb mcp`. stdout carries the MCP protocol; all logs go to stderr. */
export async function runMcpCli(argv: string[]): Promise<void> {
  let options: McpCliOptions;
  try {
    options = parseMcpArgs(argv, process.env);
  } catch (err: any) {
    console.error(`chatdb mcp: ${err.message}`);
    process.exit(1);
  }
  if (options.help) {
    printMcpHelp();
    return;
  }

  const url = options.demo ? await ensureDemoDatabase() : options.database;
  if (!url) {
    console.error("chatdb mcp: no database. Pass --db <url>, set DATABASE_URL, or use --demo.");
    process.exit(1);
  }

  const adapter = await resolveDatabaseAdapter(url, options.timeoutMs);
  const server = createChatDBMcpServer({
    adapter,
    schema: options.schema,
    maxRows: options.maxRows,
    timeoutMs: options.timeoutMs,
  });
  await server.connect(new StdioServerTransport());
  console.error(`chatdb mcp v${VERSION}: serving ${adapter.dialect} ${redactUrl(url)} (read-only)`);

  const shutdown = async () => {
    await server.close().catch(() => {});
    await adapter.close().catch(() => {});
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
```

- [ ] **Step 4: Rewrite `src/cli/index.ts`**

```ts
import { parseArgs } from "node:util";
import { ChatDB } from "../chatdb.js";
import { VERSION } from "../version.js";
import { resolveConfig } from "./config.js";
import { printHelp, printTable } from "./output.js";
import { startRepl } from "./repl.js";

async function runChatCli(argv: string[]): Promise<void> {
  const { values } = parseArgs({
    args: argv,
    options: {
      database: { type: "string", short: "d" },
      demo: { type: "boolean" },
      llm: { type: "string", short: "l" },
      "api-key": { type: "string", short: "k" },
      provider: { type: "string", short: "p" },
      model: { type: "string", short: "m" },
      schema: { type: "string", short: "s" },
      query: { type: "string", short: "q" },
      json: { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
    strict: false,
  });

  if (values.help) {
    printHelp();
    return;
  }
  if (values.version) {
    console.log(`@tiveor/chatdb v${VERSION}`);
    return;
  }
  if (values.demo) {
    const { ensureDemoDatabase } = await import("../demo/index.js");
    values.database = await ensureDemoDatabase();
  }

  const config = resolveConfig(values as Record<string, string | boolean | undefined>);

  if (values.query) {
    const db = new ChatDB(config);
    try {
      const result = await db.query(values.query as string);
      if (values.json) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(`\nSQL: ${result.sql}\n`);
        console.log(result.explanation + "\n");
        printTable(result);
        console.log(`${result.rowCount} rows | ${result.chartType}`);
      }
    } catch (err: any) {
      console.error(`Error: ${err.message}`);
      process.exitCode = 1;
    } finally {
      await db.close();
    }
    return;
  }

  console.log(`@tiveor/chatdb v${VERSION} - Chat with your database`);
  await startRepl(config);
}

const argv = process.argv.slice(2);
if (argv[0] === "mcp") {
  const { runMcpCli } = await import("../mcp/cli.js");
  await runMcpCli(argv.slice(1));
} else {
  await runChatCli(argv);
}
```

- [ ] **Step 5: Update the help text in `src/cli/output.ts`**

In `printHelp()`, change the `USAGE:` block to:
```
USAGE:
  chatdb [options]                 Chat in the terminal (needs an LLM)
  chatdb -q "your question"        Run one question and exit
  chatdb mcp --demo | --db <url>   Run the read-only MCP server (no LLM needed)
```
Under `OPTIONS:`, add the line `      --demo              Use the bundled demo store` after `-d`. Under `EXAMPLES:`, add `  chatdb mcp --db postgresql://readonly@localhost/mydb` and `  chatdb --demo -k sk-...`.

- [ ] **Step 6: Update `tsup.config.ts`**

```ts
import { readFileSync } from "node:fs";
import { defineConfig } from "tsup";

const pkg = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));
const external = ["better-sqlite3"];
const define = { __CHATDB_VERSION__: JSON.stringify(pkg.version) };

export default defineConfig([
  {
    entry: { index: "src/index.ts", "mcp/index": "src/mcp/index.ts" },
    format: ["esm", "cjs"],
    dts: true,
    splitting: false,
    clean: true,
    outDir: "dist",
    external,
    define,
  },
  {
    entry: ["src/cli/index.ts"],
    format: ["esm"],
    outDir: "dist/cli",
    banner: { js: "#!/usr/bin/env node" },
    external,
    define,
  },
]);
```
(`pg`, `mysql2`, `@modelcontextprotocol/sdk` and `zod` are `dependencies`, so tsup keeps them external automatically.)

- [ ] **Step 7: Add the `./mcp` export to the SDK `package.json`**

```json
"exports": {
  ".": {
    "types": "./dist/index.d.ts",
    "import": "./dist/index.js",
    "require": "./dist/index.cjs"
  },
  "./mcp": {
    "types": "./dist/mcp/index.d.ts",
    "import": "./dist/mcp/index.js",
    "require": "./dist/mcp/index.cjs"
  }
},
```

- [ ] **Step 8: Export the new public API from `src/index.ts`**

Replace the `// Database Adapters` and `// Guard` sections with:
```ts
// Database Adapters
export type {
  DatabaseAdapter,
  QueryResultRaw,
  TableColumnInfo,
  ExecuteOptions,
  TableDescription,
  ColumnDescription,
  ForeignKeyDescription,
} from "./db/types.js";
export { PostgresAdapter } from "./db/postgres.js";
export { MySQLAdapter } from "./db/mysql.js";
export { SQLiteAdapter } from "./db/sqlite.js";
export type { SqliteDriverName } from "./db/sqlite-driver.js";
export { resolveDatabaseAdapter } from "./db/registry.js";
export { quoteIdent } from "./db/base.js";

// Guard (reusable standalone)
export { validateSQL, ensureLimit, maskSql, stripComments, type GuardOptions } from "./guard/sql-guard.js";

// Demo data
export { ensureDemoDatabase, generateDemoDatabase } from "./demo/index.js";

// Version
export { VERSION } from "./version.js";
```

- [ ] **Step 9: Run the tests, typecheck, build, and try it by hand**

```bash
pnpm test && pnpm lint && pnpm build
node dist/cli/index.js --version
node dist/cli/index.js mcp --help
```
Expected: tests pass, the version prints `@tiveor/chatdb v0.1.0` (the real version comes from package.json), and the help text prints. Then check that the library bundle doesn't load the MCP SDK:
```bash
grep -c "modelcontextprotocol" dist/index.js || true
```
Expected: `0`.

- [ ] **Step 10: Commit**

```bash
git add src/mcp/cli.ts src/cli src/index.ts tsup.config.ts package.json src/__tests__/mcp-cli.test.ts
git commit -m "feat(cli): add mcp subcommand and --demo flag"
```

---

### Task 12: End-to-end smoke test over stdio

**Files:**
- Create: `packages/chatdb-sdk/scripts/smoke-mcp.mjs`
- Modify: SDK `package.json` scripts

- [ ] **Step 1: Create `scripts/smoke-mcp.mjs`**

```js
// Usage: node scripts/smoke-mcp.mjs <command> [args...]
// Spawns the given MCP server over stdio and checks the core tools end to end.
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("usage: node scripts/smoke-mcp.mjs <command> [args...]");
  process.exit(2);
}

const transport = new StdioClientTransport({ command, args, stderr: "inherit", env: process.env });
const client = new Client({ name: "chatdb-smoke", version: "0.0.0" });
await client.connect(transport);

const { tools } = await client.listTools();
assert.deepEqual(tools.map((t) => t.name).sort(), ["describe_table", "list_schemas", "list_tables", "run_sql"]);

const tables = await client.callTool({ name: "list_tables", arguments: {} });
assert.match(tables.content[0].text, /orders/);

const count = await client.callTool({ name: "run_sql", arguments: { sql: "SELECT COUNT(*) AS n FROM orders" } });
assert.notEqual(count.isError, true, count.content[0].text);
assert.match(count.content[0].text, /\| n \|/);

const blocked = await client.callTool({ name: "run_sql", arguments: { sql: "DELETE FROM orders" } });
assert.equal(blocked.isError, true);

await client.close();
console.log("smoke ok");
```

- [ ] **Step 2: Add the script to the SDK `package.json`**

```json
"smoke": "node scripts/smoke-mcp.mjs node dist/cli/index.js mcp --demo"
```

- [ ] **Step 3: Run it against the local build**

```bash
pnpm build && CHATDB_CACHE_DIR="$(mktemp -d)" pnpm smoke
```
Expected: `smoke ok`.

- [ ] **Step 4: Run it the way `npx` would, from the packed tarball without better-sqlite3**

```bash
PACK_DIR="$(mktemp -d)" && pnpm pack --pack-destination "$PACK_DIR"
CHATDB_CACHE_DIR="$(mktemp -d)" node scripts/smoke-mcp.mjs npm exec --yes --prefix "$PACK_DIR/run" --package="$PACK_DIR"/tiveor-chatdb-*.tgz -- chatdb mcp --demo
```
Expected: `smoke ok`. This proves the `node:sqlite` fallback works when the optional peer dependency isn't installed. If the glob isn't expanded inside the argument, resolve the tarball path into a variable first with `TGZ=$(ls "$PACK_DIR"/tiveor-chatdb-*.tgz)`.

- [ ] **Step 5: Commit**

```bash
git add scripts/smoke-mcp.mjs package.json
git commit -m "test(mcp): add stdio smoke test against the packed package"
```

---

### Task 13: Postgres and MySQL integration tests

**Files:**
- Create: `src/__tests__/integration/readonly.int.test.ts`

- [ ] **Step 1: Write the tests (skipped without env vars)**

```ts
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PostgresAdapter } from "../../db/postgres.js";
import { MySQLAdapter } from "../../db/mysql.js";
import { DatabaseError } from "../../utils/errors.js";

const PG_URL = process.env.CHATDB_TEST_PG_URL;
const MYSQL_URL = process.env.CHATDB_TEST_MYSQL_URL;

describe.skipIf(!PG_URL)("PostgresAdapter integration", () => {
  const adapter = new PostgresAdapter(PG_URL ?? "", 2, 5_000);

  beforeAll(async () => {
    await adapter.rawQuery("DROP TABLE IF EXISTS it_orders, it_customers");
    await adapter.rawQuery("CREATE TABLE it_customers (id serial PRIMARY KEY, name text NOT NULL)");
    await adapter.rawQuery(
      "CREATE TABLE it_orders (id serial PRIMARY KEY, customer_id int NOT NULL REFERENCES it_customers(id), total int NOT NULL DEFAULT 0)",
    );
    await adapter.rawQuery("INSERT INTO it_customers (name) VALUES ('Ada'), ('Grace')");
    await adapter.rawQuery("ANALYZE it_customers");
  });
  afterAll(async () => {
    await adapter.rawQuery("DROP TABLE IF EXISTS it_orders, it_customers");
    await adapter.close();
  });

  it("rejects writes inside the read-only transaction even without the guard", async () => {
    await expect(adapter.execute("INSERT INTO it_customers (name) VALUES ('Eve')")).rejects.toThrow(/read-only/);
    const rows = await adapter.execute("SELECT COUNT(*)::int AS n FROM it_customers");
    expect(rows.rows[0]).toEqual({ n: 2 });
  });

  it("enforces the statement timeout", async () => {
    await expect(adapter.execute("SELECT pg_sleep(2)", "public", { timeoutMs: 200 })).rejects.toThrow(DatabaseError);
  });

  it("describes tables with keys", async () => {
    const d = await adapter.describeTable("it_orders");
    expect(d.primaryKey).toEqual(["id"]);
    expect(d.foreignKeys).toEqual([{ column: "customer_id", referencesTable: "it_customers", referencesColumn: "id" }]);
    expect(d.columns.find((c) => c.name === "total")?.default).toBe("0");
  });

  it("estimates row counts after ANALYZE", async () => {
    expect((await adapter.estimateRowCounts())["it_customers"]).toBe(2);
  });
});

describe.skipIf(!MYSQL_URL)("MySQLAdapter integration", () => {
  const adapter = new MySQLAdapter(MYSQL_URL ?? "", 2, 5_000);

  beforeAll(async () => {
    await adapter.rawQuery("DROP TABLE IF EXISTS it_orders");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_customers");
    await adapter.rawQuery("CREATE TABLE it_customers (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL)");
    await adapter.rawQuery(
      "CREATE TABLE it_orders (id INT AUTO_INCREMENT PRIMARY KEY, customer_id INT NOT NULL, total INT NOT NULL DEFAULT 0, FOREIGN KEY (customer_id) REFERENCES it_customers(id))",
    );
    await adapter.rawQuery("INSERT INTO it_customers (name) VALUES ('Ada'), ('Grace')");
  });
  afterAll(async () => {
    await adapter.rawQuery("DROP TABLE IF EXISTS it_orders");
    await adapter.rawQuery("DROP TABLE IF EXISTS it_customers");
    await adapter.close();
  });

  it("rejects writes inside the read-only transaction even without the guard", async () => {
    await expect(adapter.execute("INSERT INTO it_customers (name) VALUES ('Eve')")).rejects.toThrow(/READ ONLY/i);
    const rows = await adapter.execute("SELECT COUNT(*) AS n FROM it_customers");
    expect(Number(rows.rows[0].n)).toBe(2);
  });

  it("describes tables with keys", async () => {
    const d = await adapter.describeTable("it_orders");
    expect(d.primaryKey).toEqual(["id"]);
    expect(d.foreignKeys).toEqual([{ column: "customer_id", referencesTable: "it_customers", referencesColumn: "id" }]);
  });
});
```

- [ ] **Step 2: Run locally (both suites are skipped)**

Run: `pnpm vitest run src/__tests__/integration`
Expected: both suites skipped and none failing. If Docker is available, you can run them for real:
```bash
docker run -d --rm --name chatdb-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=chatdb_test -p 55432:5432 postgres:16
CHATDB_TEST_PG_URL=postgresql://postgres:postgres@localhost:55432/chatdb_test pnpm vitest run src/__tests__/integration
docker stop chatdb-pg
```

- [ ] **Step 3: Commit**

```bash
git add src/__tests__/integration
git commit -m "test(db): add postgres and mysql read-only integration tests"
```

---

### Task 14: CI, release and Changesets

**Files:**
- Create: `.github/workflows/ci.yml`, `.github/workflows/release.yml`, `.github/dependabot.yml`, `.changeset/config.json`, `.changeset/README.md`, `.changeset/mcp-server.md`

- [ ] **Step 1: `.github/workflows/ci.yml`**

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:

permissions:
  contents: read

jobs:
  test:
    name: Test (Node ${{ matrix.node }})
    runs-on: ubuntu-latest
    strategy:
      fail-fast: false
      matrix:
        node: [22, 24]
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: ${{ matrix.node }}
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm typecheck
      - run: pnpm test
      - run: pnpm build
      - name: MCP smoke test (stdio, demo database)
        working-directory: packages/chatdb-sdk
        run: CHATDB_CACHE_DIR="$RUNNER_TEMP/chatdb-cache" pnpm smoke

  integration:
    name: Integration (Postgres 16, MySQL 8.4)
    runs-on: ubuntu-latest
    services:
      postgres:
        image: postgres:16
        env:
          POSTGRES_PASSWORD: postgres
          POSTGRES_DB: chatdb_test
        ports: ["5432:5432"]
        options: >-
          --health-cmd "pg_isready -U postgres"
          --health-interval 5s --health-timeout 5s --health-retries 20
      mysql:
        image: mysql:8.4
        env:
          MYSQL_ROOT_PASSWORD: root
          MYSQL_DATABASE: chatdb_test
        ports: ["3306:3306"]
        options: >-
          --health-cmd "mysqladmin ping -h 127.0.0.1 -proot"
          --health-interval 5s --health-timeout 5s --health-retries 30
    env:
      CHATDB_TEST_PG_URL: postgresql://postgres:postgres@localhost:5432/chatdb_test
      CHATDB_TEST_MYSQL_URL: mysql://root:root@127.0.0.1:3306/chatdb_test
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm --filter @tiveor/chatdb exec vitest run src/__tests__/integration
```

- [ ] **Step 2: `.github/workflows/release.yml`**

```yaml
name: Release

on:
  push:
    branches: [main]

concurrency: ${{ github.workflow }}-${{ github.ref }}

permissions:
  contents: write
  pull-requests: write
  id-token: write # npm trusted publishing (OIDC) + provenance

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          cache: pnpm
          registry-url: https://registry.npmjs.org
      - run: pnpm install --frozen-lockfile
      - name: Create release PR or publish
        uses: changesets/action@v1
        with:
          version: pnpm changeset version
          publish: pnpm release
          createGithubReleases: true
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          NPM_CONFIG_PROVENANCE: "true"
```
Publishing depends on trusted publishing being configured on npmjs.com (a manual step for the maintainer). Before merging, check that the pnpm version in use supports OIDC trusted publishing (`pnpm help publish`, look for provenance/OIDC). If it doesn't, change `publish:` to `npx changeset publish` and set `"npmClient": "npm"`-equivalent behavior by running `pnpm --filter @tiveor/chatdb build && cd packages/chatdb-sdk && npm publish --provenance --access public` as a `publish` script at the root.

- [ ] **Step 3: `.github/dependabot.yml`**

```yaml
version: 2
updates:
  - package-ecosystem: npm
    directory: /
    schedule:
      interval: weekly
    groups:
      dev-dependencies:
        dependency-type: development
  - package-ecosystem: github-actions
    directory: /
    schedule:
      interval: weekly
```

- [ ] **Step 4: Changesets config and the first changeset**

`.changeset/config.json`:
```json
{
  "$schema": "https://unpkg.com/@changesets/config@3.1.1/schema.json",
  "changelog": "@changesets/cli/changelog",
  "commit": false,
  "access": "public",
  "baseBranch": "main",
  "updateInternalDependencies": "patch",
  "ignore": [],
  "privatePackages": { "version": false, "tag": false }
}
```
`.changeset/README.md`:
```md
# Changesets

Every PR that changes `@tiveor/chatdb` adds a changeset: run `pnpm changeset`, pick the bump, write one line for the changelog. Merging to `main` opens a "Version Packages" PR; merging that PR publishes to npm.
```
`.changeset/mcp-server.md`:
```md
---
"@tiveor/chatdb": minor
---

Add `chatdb mcp`, a read-only MCP server for Claude Code, Claude Desktop, Cursor and VS Code (`npx -y @tiveor/chatdb mcp --demo`). Queries now run inside database-enforced read-only transactions with timeouts, the SQL guard lexes comments and quotes before checking, SQLite works without native builds via `node:sqlite`, and `--demo` opens a bundled sample store. Requires Node.js 22.13+.
```

- [ ] **Step 5: Validate the YAML and commit**

```bash
cd /Users/alvarotech/dev/chatdb/chatdb
node -e "for (const f of ['.github/workflows/ci.yml','.github/workflows/release.yml','.github/dependabot.yml']) { require('fs').readFileSync(f,'utf8'); console.log('ok', f) }"
pnpm changeset status
git add .github .changeset
git commit -m "ci: add test matrix, db integration job, changesets release and dependabot"
```
Expected: `pnpm changeset status` lists `@tiveor/chatdb` with a minor bump.

---

### Task 15: Community files

**Files:**
- Create: `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md`, `.github/ISSUE_TEMPLATE/bug_report.yml`, `.github/ISSUE_TEMPLATE/feature_request.yml`, `.github/ISSUE_TEMPLATE/config.yml`, `.github/pull_request_template.md`

- [ ] **Step 1: `CONTRIBUTING.md`**

```md
# Contributing to ChatDB

Thanks for helping. This guide gets you from clone to merged PR.

## Setup

Requirements: Node.js 22.13+ and pnpm (`corepack enable`).

```bash
git clone https://github.com/tiveor/chatdb.git
cd chatdb
pnpm install
pnpm test        # unit tests (SDK)
pnpm typecheck
pnpm build
```

Try the MCP server against the demo store:

```bash
cd packages/chatdb-sdk
pnpm build && node dist/cli/index.js mcp --demo   # speaks MCP on stdio
pnpm smoke                                          # scripted end-to-end check
```

## Layout

- `packages/chatdb-sdk` — the `@tiveor/chatdb` package: SDK, CLI and MCP server. Almost all work happens here.
- `server`, `client` — the demo web app built on the SDK.

## Tests

- Unit tests live next to the code in `src/__tests__`. New behavior needs a test.
- Postgres and MySQL integration tests run in CI. Locally they are skipped unless you set `CHATDB_TEST_PG_URL` / `CHATDB_TEST_MYSQL_URL`.
- Anything touching `src/guard` or adapter `execute()` is security-sensitive: add a test that proves the bypass you considered is blocked.

## Pull requests

1. Branch as `type/short-description` (`feat/…`, `fix/…`, `docs/…`).
2. Commit with [Conventional Commits](https://www.conventionalcommits.org/): `feat(mcp): add …`.
3. If the change affects the published package, run `pnpm changeset` and commit the generated file.
4. CI must be green.

## Reporting security issues

Do not open a public issue for a guard bypass or data exposure. See [SECURITY.md](SECURITY.md).
```

- [ ] **Step 2: `SECURITY.md`**

```md
# Security Policy

ChatDB connects AI agents to real databases, so we treat read-only bypasses as security bugs.

## Supported versions

The latest minor release of `@tiveor/chatdb` receives security fixes.

## Reporting a vulnerability

Report privately through [GitHub Security Advisories](https://github.com/tiveor/chatdb/security/advisories/new). Please include the SQL (or tool call) that demonstrates the issue, the database and version, and what you expected to happen.

We aim to acknowledge reports within 3 business days and to ship a fix or mitigation within 30 days.

## Threat model

In scope:
- SQL that modifies data, schema, or server state through `run_sql`, `ChatDB.query()`/`ask()`, or the CLI while writes are not enabled.
- Bypasses of the statement timeout or row limits that allow resource exhaustion.
- Leaking connection credentials through tool output or logs.

Out of scope:
- Anything possible with `allowWrites: true`.
- Reading data the configured database user is allowed to read. ChatDB is read-only, not an access-control layer: connect with a least-privilege, read-only database role.
```

- [ ] **Step 3: `CODE_OF_CONDUCT.md`**

Download the official Contributor Covenant 2.1 text and set the contact:
```bash
curl -fsSL https://www.contributor-covenant.org/version/2/1/code_of_conduct/code_of_conduct.md -o CODE_OF_CONDUCT.md
```
Replace the `[INSERT CONTACT METHOD]` placeholder with `a private report through GitHub Security Advisories (https://github.com/tiveor/chatdb/security/advisories/new) or a direct message to the maintainer on GitHub (tiveor)`. Check it with `grep -n "INSERT" CODE_OF_CONDUCT.md`. Expected: no output.

- [ ] **Step 4: Issue and PR templates**

`.github/ISSUE_TEMPLATE/bug_report.yml`:
```yaml
name: Bug report
description: Something does not work as documented
labels: [bug]
body:
  - type: textarea
    id: what
    attributes:
      label: What happened?
      description: Include the command or tool call, and the full error.
    validations:
      required: true
  - type: textarea
    id: expected
    attributes:
      label: What did you expect?
    validations:
      required: true
  - type: input
    id: version
    attributes:
      label: "@tiveor/chatdb version"
      placeholder: "0.2.0"
    validations:
      required: true
  - type: dropdown
    id: database
    attributes:
      label: Database
      options: [PostgreSQL, MySQL, MariaDB, SQLite, Demo database]
    validations:
      required: true
  - type: dropdown
    id: entry
    attributes:
      label: How are you using it?
      options: [MCP server, CLI, SDK, Web app]
    validations:
      required: true
  - type: input
    id: node
    attributes:
      label: Node.js version and OS
      placeholder: "Node 22.13, macOS 26"
```
`.github/ISSUE_TEMPLATE/feature_request.yml`:
```yaml
name: Feature request
description: Suggest an idea
labels: [enhancement]
body:
  - type: textarea
    id: problem
    attributes:
      label: What problem would this solve?
    validations:
      required: true
  - type: textarea
    id: proposal
    attributes:
      label: What would you like to happen?
  - type: textarea
    id: alternatives
    attributes:
      label: Alternatives you considered
```
`.github/ISSUE_TEMPLATE/config.yml`:
```yaml
blank_issues_enabled: false
contact_links:
  - name: Security vulnerability
    url: https://github.com/tiveor/chatdb/security/advisories/new
    about: Report guard bypasses and data exposure privately.
```
`.github/pull_request_template.md`:
```md
## What and why

<!-- One or two sentences. Link the issue if there is one. -->

## Checklist

- [ ] Tests added or updated
- [ ] `pnpm test` and `pnpm typecheck` pass
- [ ] Changeset added (`pnpm changeset`) if the published package changes
- [ ] Docs updated if behavior or flags changed
```

- [ ] **Step 5: Commit**

```bash
git add CONTRIBUTING.md SECURITY.md CODE_OF_CONDUCT.md .github/ISSUE_TEMPLATE .github/pull_request_template.md
git commit -m "docs: add contributing guide, security policy, code of conduct and templates"
```

---

### Task 16: README rewrite, demo media, changelog

**Files:**
- Rewrite: `README.md` (root)
- Modify: `packages/chatdb-sdk/README.md`, `CHANGELOG.md`
- Create: `docs/demo/RECORDING.md`, `docs/demo/cli.tape`

- [ ] **Step 1: Read the current READMEs**

Read `README.md` and `packages/chatdb-sdk/README.md` in full. The SDK, CLI, web app and LLM setup sections are kept but moved below the new MCP sections. Fix any facts the new code changed: Node 22.13+, drivers now bundled, the SQLite fallback.

- [ ] **Step 2: Write the new top of the root `README.md`**

Everything above the current `## Use as npm Package` section is replaced by:
````md
# ChatDB

**Let Claude, Cursor or any AI agent explore your SQL database, safely.** ChatDB is a read-only MCP server, CLI and TypeScript SDK for PostgreSQL, MySQL and SQLite.

[![npm](https://img.shields.io/npm/v/@tiveor/chatdb)](https://www.npmjs.com/package/@tiveor/chatdb)
[![CI](https://github.com/tiveor/chatdb/actions/workflows/ci.yml/badge.svg)](https://github.com/tiveor/chatdb/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![ChatDB Demo](demo.gif)

## Try it in 10 seconds

No database or API key needed. This runs against a built-in demo coffee store:

```bash
claude mcp add chatdb -- npx -y @tiveor/chatdb mcp --demo
```

Then ask Claude: *"Why did revenue drop in March 2026?"*

## Connect your database

Pass any connection string. **Use a read-only database user** (see [Security](#security-model)).

```bash
claude mcp add chatdb -e DATABASE_URL="postgresql://readonly:pass@host:5432/app" -- npx -y @tiveor/chatdb mcp
```

<details>
<summary><b>Claude Desktop</b>: <code>claude_desktop_config.json</code></summary>

```json
{
  "mcpServers": {
    "chatdb": {
      "command": "npx",
      "args": ["-y", "@tiveor/chatdb", "mcp", "--db", "postgresql://readonly:pass@host:5432/app"]
    }
  }
}
```
</details>

<details>
<summary><b>Cursor</b>: <code>.cursor/mcp.json</code></summary>

```json
{
  "mcpServers": {
    "chatdb": {
      "command": "npx",
      "args": ["-y", "@tiveor/chatdb", "mcp", "--db", "./data/app.sqlite"]
    }
  }
}
```
</details>

<details>
<summary><b>VS Code</b>: <code>.vscode/mcp.json</code></summary>

```json
{
  "servers": {
    "chatdb": {
      "type": "stdio",
      "command": "npx",
      "args": ["-y", "@tiveor/chatdb", "mcp", "--db", "mysql://readonly:pass@localhost:3306/shop"]
    }
  }
}
```
</details>

Options: `--schema <name>`, `--max-rows <n>` (default 500), `--timeout <ms>` (default 10000). Without `--db`, `DATABASE_URL` is used.

### What the agent gets

| Tool | What it does |
|---|---|
| `list_schemas` | Schemas (Postgres), databases (MySQL) or `main` (SQLite) |
| `list_tables` | Tables with approximate row counts |
| `describe_table` | Columns, types, primary and foreign keys, 3 sample rows |
| `run_sql` | One read-only `SELECT`/`WITH`, returned as a compact table |

There is also a `chatdb://schema/{schema}` resource and an `explore-database` prompt that maps the database and suggests the questions worth asking.

No LLM key is needed: your agent writes the SQL, and ChatDB makes sure it can only read.

## Security model

ChatDB assumes the SQL it receives might be hostile and applies two independent layers:

1. **Guard.** Before anything reaches the database, the statement is lexed (comments, quoted strings, dollar quotes and MySQL `/*! */` comments are handled) and rejected unless it is a single `SELECT`/`WITH`. Locking clauses (`FOR UPDATE`), `SELECT … INTO`, and side-effect functions (`pg_terminate_backend`, `pg_sleep`, `lo_import`, `dblink`, `SLEEP`, `LOAD_FILE`, …) are blocked.
2. **The database itself.** PostgreSQL queries run in `BEGIN READ ONLY` with `statement_timeout` and are always rolled back. MySQL uses `START TRANSACTION READ ONLY` with `max_execution_time`. SQLite files are opened read-only.

Results are capped by rows and bytes so one wide table can't flood the model's context.

**Known limits:** a read-only transaction can't stop every server-side function, and SQLite has no statement timeout. ChatDB is not an access-control layer. **Connect with a least-privilege, read-only database role**; ChatDB is the second line of defense, not the first. Found a bypass? See [SECURITY.md](SECURITY.md).

## Requirements

Node.js 22.13+. Drivers for PostgreSQL and MySQL are included. SQLite uses Node's built-in `node:sqlite`, or `better-sqlite3` if you have it installed.

---
````
Then keep the existing `## Use as npm Package` section and everything after it, updated:
- Change `npm install @tiveor/chatdb pg    # or mysql2, or better-sqlite3` to `npm install @tiveor/chatdb`.
- In the CLI section, add `npx @tiveor/chatdb --demo -k sk-...` as the first example.
- In Tech Stack, change "zero deps" to "PostgreSQL and MySQL drivers included, ESM + CJS".
- In Prerequisites, change Node to `>= 22.13`.
- Add a `## Contributing` section at the end: `See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).`

- [ ] **Step 3: Update `packages/chatdb-sdk/README.md`**

Directly after its title and one-line description, insert the "Try it in 10 seconds", "Connect your database" (with the three `<details>` blocks), "What the agent gets", and "Security model" sections from Step 2. Use absolute GitHub URLs for links, because npm renders relative links wrong: `https://github.com/tiveor/chatdb/blob/main/SECURITY.md`. Update the install line and Node requirement the same way as in Step 2.

- [ ] **Step 4: `docs/demo/RECORDING.md` and `docs/demo/cli.tape`**

`docs/demo/RECORDING.md`:
```md
# Recording the README demo

Target: a 20–30 s GIF of Claude Code answering a real question against the demo store.

1. Fresh terminal, 110×30, dark theme, font size 16.
2. `claude mcp add chatdb -- npx -y @tiveor/chatdb mcp --demo` (do this before recording).
3. Start recording (e.g. `asciinema rec demo.cast`, or a screen recorder at 2x).
4. In Claude Code, ask: `Why did revenue drop in March 2026? Check by region.`
5. Let it call list_tables → describe_table → run_sql a few times and give the answer (West region, shipping-delay refunds).
6. Stop. Convert with `agg demo.cast demo.gif --speed 1.5` (asciinema) or trim the screen recording and export as GIF under 5 MB.
7. Replace `demo.gif` at the repo root.
```
`docs/demo/cli.tape` ([VHS](https://github.com/charmbracelet/vhs)):
```
Output docs/demo/cli-mcp-help.gif
Set FontSize 16
Set Width 1100
Set Height 600
Type "npx -y @tiveor/chatdb mcp --help"
Enter
Sleep 4s
```

- [ ] **Step 5: Root `CHANGELOG.md`**

Under `## [Unreleased]`, add:
```md
### Added

- `chatdb mcp`: read-only MCP server for Claude Code, Claude Desktop, Cursor and VS Code, with `list_schemas`, `list_tables`, `describe_table` and `run_sql` tools, a schema resource and an `explore-database` prompt.
- `--demo`: built-in, deterministic demo store for the MCP server and CLI.
- `describeTable()` and `estimateRowCounts()` on every database adapter.
- SQLite works without native builds through Node's `node:sqlite`.
- CI on Node 22/24 with Postgres and MySQL integration tests, Changesets releases with npm provenance, contributor docs.

### Changed

- Queries run in database-enforced read-only transactions with statement timeouts (Postgres, MySQL).
- The SQL guard lexes comments, strings and dollar quotes before checking, and blocks locking clauses, `SELECT … INTO` and side-effect functions.
- `ensureLimit` only honors a top-level trailing `LIMIT` and lowers limits above `maxRows`.
- `pg` and `mysql2` are now regular dependencies.
- Requires Node.js 22.13+.
```

- [ ] **Step 6: Commit**

```bash
git add README.md packages/chatdb-sdk/README.md CHANGELOG.md docs/demo
git commit -m "docs: lead readme with mcp quickstart and security model"
```

---

### Task 17: Final verification

- [ ] **Step 1: Clean install, then the full check**

```bash
cd /Users/alvarotech/dev/chatdb/chatdb
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test && pnpm build
cd packages/chatdb-sdk && CHATDB_CACHE_DIR="$(mktemp -d)" pnpm smoke
```
Expected: everything passes and the last line is `smoke ok`. The count should be 256 original tests plus the new ones, all passing.

- [ ] **Step 2: Check the package contents**

```bash
cd packages/chatdb-sdk && pnpm pack --dry-run 2>&1 | tail -30
```
Expected: only `dist/**`, `README.md`, `LICENSE`, `CHANGELOG.md` and `package.json`. There must be no `scripts/`, `coverage/` or `src/`.

- [ ] **Step 3: Check that the web app still runs against the SDK**

```bash
cd /Users/alvarotech/dev/chatdb/chatdb && grep -n "chatdb" server/package.json
```
If the server depends on `workspace:*`, start it on a free port that no Hangar recipe uses (for example `PORT=4789 pnpm --filter server dev`). Check that `curl -s localhost:4789/api/schema/tables` responds, then stop it. If it depends on the published `^0.1.0`, nothing changes. Note it for Phase 2.

- [ ] **Step 4: Search for secrets before pushing**

```bash
git diff main --stat && git diff main | grep -nEi "(sk-[a-z0-9]{10,}|password=|api[_-]?key\s*=\s*['\"][^'\"]+)" || echo "clean"
```
Expected: `clean` (the README and test placeholders are `pass`, `secret` and `sk-...`, which don't match).
