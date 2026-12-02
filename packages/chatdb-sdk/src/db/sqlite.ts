import type { DatabaseDialect } from "../types.js";
import { DatabaseError } from "../utils/errors.js";
import { BaseDatabaseAdapter } from "./base.js";
import { openSqlite, type SqliteConnection, type SqliteDriverName } from "./sqlite-driver.js";
import { SqliteQueryRunner } from "./sqlite-worker.js";
import type { ExecuteOptions, QueryResultRaw, TableColumnInfo, TableDescription } from "./types.js";

export class SQLiteAdapter extends BaseDatabaseAdapter {
  readonly dialect: DatabaseDialect = "sqlite";
  readonly defaultSchema = "main";
  /** Main-thread handle for catalog queries (rawQuery and the introspection built on it). */
  private conn: SqliteConnection | null = null;
  /** Separate read-only handle in a child process for execute(), so timeouts can stop a query. */
  private runner: SqliteQueryRunner | null = null;

  constructor(
    private filePath: string,
    private driver?: SqliteDriverName,
    /** Default per-query timeout for execute(), in milliseconds. */
    private timeout = 10_000,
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

  async execute(sql: string, _schema?: string, options: ExecuteOptions = {}): Promise<QueryResultRaw> {
    const { timeoutMs = this.timeout } = options;
    // Always read-only: SQLite has no per-statement read-only transaction, so the connection
    // itself is the barrier. allowWrites does not apply to SQLite. The runner also rejects
    // statements that return no rows: the read-only handle still lets VACUUM INTO write a new
    // file, and ATTACH, CREATE TEMP or PRAGMA assignments change session state.
    this.runner ??= new SqliteQueryRunner(this.filePath, this.driver);
    try {
      const { columns, rows } = await this.runner.run(sql, timeoutMs);
      return { columns, rows, rowCount: rows.length };
    } catch (err: any) {
      throw new DatabaseError(err?.message ?? String(err), this.dialect);
    }
  }

  async describeTable(table: string, schemaName?: string): Promise<TableDescription> {
    // Views are included: pragma_table_info works on them, and they have no keys.
    const name = await this.resolveTableName(table, schemaName ?? "main");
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

  async rawQuery<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const conn = await this.getConn();
    const stmt = conn.prepare(sql);
    return (params ? stmt.all(...params) : stmt.all()) as T[];
  }

  async getColumns(schemaName?: string): Promise<TableColumnInfo[]> {
    const tables = await this.listTables(schemaName);
    const result: TableColumnInfo[] = [];

    for (const tableName of tables) {
      const columns = await this.rawQuery<{
        name: string;
        type: string;
      }>(`PRAGMA table_info("${tableName.replace(/"/g, '""')}")`);

      for (const col of columns) {
        result.push({
          tableName,
          columnName: col.name,
          dataType: col.type || "TEXT",
        });
      }
    }

    return result;
  }

  async listSchemas(): Promise<string[]> {
    return ["main"];
  }

  async listTables(schemaName?: string): Promise<string[]> {
    if (schemaName !== undefined && schemaName.toLowerCase() !== "main") {
      throw new DatabaseError(`Schema "${schemaName}" does not exist: SQLite only has the "main" schema`, this.dialect);
    }
    const rows = await this.rawQuery<{ name: string }>(
      `SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY name`,
    );
    return rows.map((r) => r.name);
  }

  async close(): Promise<void> {
    if (this.runner) {
      this.runner.close();
      this.runner = null;
    }
    if (this.conn) {
      this.conn.close();
      this.conn = null;
    }
  }
}
