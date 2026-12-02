import type { DatabaseDialect } from "../types.js";
import { DatabaseError } from "../utils/errors.js";
import { BaseDatabaseAdapter, quoteIdent } from "./base.js";
import type { ExecuteOptions, QueryResultRaw, TableColumnInfo, TableDescription } from "./types.js";

export class PostgresAdapter extends BaseDatabaseAdapter {
  readonly dialect: DatabaseDialect = "postgresql";
  readonly defaultSchema = "public";
  private pool: any = null;

  constructor(
    private connectionString: string,
    private poolSize = 5,
    private timeout = 10_000,
  ) {
    super();
  }

  private async getPool() {
    if (!this.pool) {
      let pg: any;
      try {
        pg = await import("pg");
      } catch {
        throw new DatabaseError(
          'PostgreSQL driver not found. Install it: npm install pg',
          this.dialect,
        );
      }
      const Pool = pg.default?.Pool ?? pg.Pool;
      this.pool = new Pool({
        connectionString: this.connectionString,
        max: this.poolSize,
        statement_timeout: this.timeout,
        // Without it, connecting to an unreachable host waits for the OS TCP timeout (minutes).
        connectionTimeoutMillis: this.timeout,
      });
    }
    return this.pool;
  }

  async execute(sql: string, schema = "public", options: ExecuteOptions = {}): Promise<QueryResultRaw> {
    const { readOnly = true, timeoutMs = this.timeout } = options;
    const pool = await this.getPool();
    const client = await pool.connect();
    // While checked out, the pool no longer listens for this client's errors. Without a
    // listener, a backend that dies mid-query (e.g. pg_terminate_backend) emits an
    // unhandled 'error' event and crashes the process.
    let brokenErr: unknown = null;
    const onError = (err: unknown) => {
      brokenErr = err;
    };
    client.on("error", onError);
    try {
      await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
      await client.query(`SET LOCAL statement_timeout = ${Math.max(1, Math.floor(timeoutMs))}`);
      await this.setSearchPath(client, schema);
      // The extended protocol accepts exactly one statement. The simple protocol would run
      // "SELECT 1; COMMIT; INSERT ..." in full and escape the read-only transaction.
      const result = await client.query({ text: sql, queryMode: "extended" });
      await client.query(readOnly ? "ROLLBACK" : "COMMIT");
      return {
        columns: result.fields.map((f: any) => f.name),
        rows: result.rows,
        rowCount: result.rowCount ?? 0,
      };
    } catch (err: any) {
      await client.query("ROLLBACK").catch((rollbackErr: unknown) => {
        // The session state is unknown: make the pool destroy this client.
        brokenErr ??= rollbackErr;
      });
      throw new DatabaseError(err.message, this.dialect);
    } finally {
      client.removeListener("error", onError);
      if (brokenErr) client.release(brokenErr);
      else client.release();
    }
  }

  /**
   * Point unqualified names at `schema`. Postgres silently skips a search_path entry that does
   * not exist, which would run the query against public instead, so a missing schema is an error.
   * public stays as a fallback after the user's schema: extensions (PostGIS, citext, hstore,
   * pg_trgm, ...) install their functions, types and operators there, and queries against other
   * schemas rely on them, as with the server's default search_path ("$user", public).
   */
  private async setSearchPath(client: any, schema: string): Promise<void> {
    const found = await client.query({ text: "SELECT 1 FROM pg_namespace WHERE nspname = $1", values: [schema] });
    if (!found.rows?.length) throw new DatabaseError(`Schema "${schema}" does not exist`, this.dialect);
    const path = schema === "public" ? quoteIdent(this.dialect, schema) : `${quoteIdent(this.dialect, schema)}, public`;
    await client.query(`SET LOCAL search_path TO ${path}`);
  }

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

  async rawQuery<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    const pool = await this.getPool();
    const result = await pool.query(sql, params);
    return result.rows;
  }

  async getColumns(schemaName = "public"): Promise<TableColumnInfo[]> {
    const rows = await this.rawQuery<{
      table_name: string;
      column_name: string;
      data_type: string;
    }>(
      `SELECT t.table_name, c.column_name, c.data_type
       FROM information_schema.tables t
       JOIN information_schema.columns c
         ON t.table_name = c.table_name AND t.table_schema = c.table_schema
       WHERE t.table_schema = $1 AND t.table_type IN ('BASE TABLE', 'VIEW')
       ORDER BY t.table_name, c.ordinal_position`,
      [schemaName],
    );
    return rows.map((r) => ({
      tableName: r.table_name,
      columnName: r.column_name,
      dataType: r.data_type,
    }));
  }

  async listSchemas(): Promise<string[]> {
    const rows = await this.rawQuery<{ schema_name: string }>(
      `SELECT schema_name FROM information_schema.schemata
       WHERE schema_name NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
       ORDER BY schema_name`,
    );
    return rows.map((r) => r.schema_name);
  }

  async listTables(schemaName = "public"): Promise<string[]> {
    const rows = await this.rawQuery<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema = $1 AND table_type IN ('BASE TABLE', 'VIEW')
       ORDER BY table_name`,
      [schemaName],
    );
    return rows.map((r) => r.table_name);
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}
