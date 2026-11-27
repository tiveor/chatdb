import { createRequire } from "node:module";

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
  const nodeSqlite: any = loadNodeSqlite();
  if (!nodeSqlite?.DatabaseSync) {
    throw new Error("No SQLite driver available. Use Node.js >= 22.13 or install better-sqlite3.");
  }
  return wrapNodeSqlite(nodeSqlite.DatabaseSync, path, options.readOnly);
}

/**
 * Load node:sqlite through require. A static or dynamic `import("node:sqlite")` is rewritten by
 * vite-node under vitest (it strips the "node:" prefix and fails to resolve "sqlite"), while
 * createRequire goes straight to Node. Returns null on Node versions without node:sqlite.
 */
function loadNodeSqlite(): any {
  try {
    // The CJS build has no import.meta.url (but has a native require); ESM has no require.
    const url = import.meta.url;
    const req = url ? createRequire(url) : require;
    return req("node:sqlite");
  } catch {
    return null;
  }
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
