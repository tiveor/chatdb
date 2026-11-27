import type { DatabaseDialect } from "../types.js";
import { DatabaseError } from "../utils/errors.js";
import { BaseDatabaseAdapter } from "./base.js";
import type { ExecuteOptions, QueryResultRaw, TableColumnInfo, TableDescription } from "./types.js";

export class MySQLAdapter extends BaseDatabaseAdapter {
  readonly dialect: DatabaseDialect = "mysql";
  readonly defaultSchema: string;
  private pool: any = null;

  constructor(
    private connectionString: string,
    private poolSize = 5,
    private timeout = 10_000,
  ) {
    super();
    // Extract database name from connection string for default schema
    const match = connectionString.match(/:\/\/[^/]*\/([^/?]+)/);
    this.defaultSchema = match?.[1] ?? "mysql";
  }

  private async getPool() {
    if (!this.pool) {
      let mysql: any;
      try {
        mysql = await import("mysql2/promise");
      } catch {
        throw new DatabaseError(
          "MySQL driver not found. Install it: npm install mysql2",
          this.dialect,
        );
      }
      const createPool = mysql.default?.createPool ?? mysql.createPool;
      this.pool = createPool({
        uri: this.connectionString,
        connectionLimit: this.poolSize,
        connectTimeout: this.timeout,
        // mysql2's default, stated explicitly: execute() must run exactly one statement.
        multipleStatements: false,
      });
    }
    return this.pool;
  }

  async execute(sql: string, schema?: string, options: ExecuteOptions = {}): Promise<QueryResultRaw> {
    const { readOnly = true, timeoutMs = this.timeout } = options;
    const pool = await this.getPool();
    // One connection for the whole sequence: USE and the transaction must share a session.
    const conn = await pool.getConnection();
    let broken = false;
    let timeoutVar: string | null = null;
    try {
      if (schema) {
        const safeName = schema.replace(/[^a-zA-Z0-9_\-]/g, "");
        await conn.query(`USE \`${safeName}\``);
      }
      timeoutVar = await this.setStatementTimeout(conn, Math.max(1, Math.floor(timeoutMs)));
      // DDL (CREATE, DROP, TRUNCATE, ALTER) commits implicitly and then runs outside the
      // READ ONLY transaction. A read-only session makes it fail with ERROR 1792 as well.
      await conn.query(readOnly ? "SET SESSION TRANSACTION READ ONLY" : "SET SESSION TRANSACTION READ WRITE");
      await conn.query(readOnly ? "START TRANSACTION READ ONLY" : "START TRANSACTION");
      const [rows, fields] = await conn.query(sql);
      await conn.query(readOnly ? "ROLLBACK" : "COMMIT");
      return {
        columns: fields?.map((f: any) => f.name) ?? [],
        rows: Array.isArray(rows) ? rows : [],
        rowCount: Array.isArray(rows) ? rows.length : 0,
      };
    } catch (err: any) {
      await conn.query("ROLLBACK").catch(() => {
        // The session state is unknown: do not return this connection to the pool.
        broken = true;
      });
      throw new DatabaseError(err.message, this.dialect);
    } finally {
      // Session state outlives release(): undo it so rawQuery calls that later reuse this
      // pooled connection do not inherit a short timeout or a read-only session.
      if (!broken) broken = !(await this.resetSession(conn, timeoutVar));
      if (broken) conn.destroy();
      else conn.release();
    }
  }

  /** Best-effort reset of the session state execute() sets. Returns false if it failed. */
  private async resetSession(conn: any, timeoutVar: string | null): Promise<boolean> {
    try {
      await conn.query("SET SESSION TRANSACTION READ WRITE");
      if (timeoutVar) await conn.query(`SET SESSION ${timeoutVar} = 0`);
      return true;
    } catch {
      return false;
    }
  }

  /**
   * MySQL caps SELECTs with max_execution_time (milliseconds). MariaDB does not know that
   * variable (ER_UNKNOWN_SYSTEM_VARIABLE, errno 1193) and uses max_statement_time (seconds).
   * Any other error is real and propagates.
   * Returns the name of the variable that was set, so it can be reset later.
   */
  private async setStatementTimeout(conn: any, timeoutMs: number): Promise<string> {
    try {
      await conn.query(`SET SESSION max_execution_time = ${timeoutMs}`);
      return "max_execution_time";
    } catch (err: any) {
      if (err?.errno !== 1193) throw err;
      await conn.query(`SET SESSION max_statement_time = ${(timeoutMs / 1000).toFixed(3)}`);
      return "max_statement_time";
    }
  }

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

  async rawQuery<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const pool = await this.getPool();
    const [rows] = await pool.query(sql, params);
    return rows as T[];
  }

  async getColumns(schemaName?: string): Promise<TableColumnInfo[]> {
    const db = schemaName ?? this.defaultSchema;
    const rows = await this.rawQuery<{
      TABLE_NAME: string;
      COLUMN_NAME: string;
      DATA_TYPE: string;
    }>(
      `SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = ?
       ORDER BY TABLE_NAME, ORDINAL_POSITION`,
      [db],
    );
    return rows.map((r) => ({
      tableName: r.TABLE_NAME,
      columnName: r.COLUMN_NAME,
      dataType: r.DATA_TYPE,
    }));
  }

  async listSchemas(): Promise<string[]> {
    const rows = await this.rawQuery<{ Database: string }>("SHOW DATABASES");
    const system = ["information_schema", "mysql", "performance_schema", "sys"];
    return rows.map((r) => r.Database).filter((d) => !system.includes(d));
  }

  async listTables(schemaName?: string): Promise<string[]> {
    const db = schemaName ?? this.defaultSchema;
    const rows = await this.rawQuery<{ TABLE_NAME: string }>(
      `SELECT TABLE_NAME FROM information_schema.TABLES
       WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'
       ORDER BY TABLE_NAME`,
      [db],
    );
    return rows.map((r) => r.TABLE_NAME);
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}
