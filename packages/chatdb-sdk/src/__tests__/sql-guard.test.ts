import { describe, it, expect } from "vitest";
import { validateSQL, ensureLimit, maskSql, stripComments, prepareReadOnlySql } from "../guard/sql-guard.js";

describe("validateSQL", () => {
  // === ALLOWED QUERIES ===

  it("allows simple SELECT", () => {
    expect(validateSQL("SELECT * FROM users")).toEqual({ valid: true });
  });

  it("allows SELECT with WHERE", () => {
    expect(validateSQL("SELECT id, name FROM users WHERE active = true")).toEqual({ valid: true });
  });

  it("allows SELECT with JOIN", () => {
    expect(validateSQL("SELECT u.name, o.total FROM users u JOIN orders o ON u.id = o.user_id")).toEqual({ valid: true });
  });

  it("allows SELECT with aggregation and GROUP BY", () => {
    expect(validateSQL("SELECT status, COUNT(*) FROM orders GROUP BY status")).toEqual({ valid: true });
  });

  it("allows SELECT with subquery", () => {
    expect(validateSQL("SELECT * FROM users WHERE id IN (SELECT user_id FROM orders)")).toEqual({ valid: true });
  });

  it("allows CTE (WITH ... AS)", () => {
    expect(validateSQL("WITH active AS (SELECT * FROM users WHERE active = true) SELECT * FROM active")).toEqual({ valid: true });
  });

  it("allows case-insensitive SELECT", () => {
    expect(validateSQL("select * from users")).toEqual({ valid: true });
    expect(validateSQL("Select * From Users")).toEqual({ valid: true });
  });

  it("allows case-insensitive WITH", () => {
    expect(validateSQL("with cte as (select 1) select * from cte")).toEqual({ valid: true });
  });

  it("allows trailing semicolon (single statement)", () => {
    expect(validateSQL("SELECT * FROM users;")).toEqual({ valid: true });
  });

  it("allows keywords inside string literals", () => {
    expect(validateSQL("SELECT * FROM users WHERE name = 'DELETE ME'")).toEqual({ valid: true });
  });

  it("allows keywords inside string literals with INSERT", () => {
    expect(validateSQL("SELECT * FROM users WHERE bio = 'I want to INSERT data'")).toEqual({ valid: true });
  });

  it("allows LIMIT clause", () => {
    expect(validateSQL("SELECT * FROM users LIMIT 10")).toEqual({ valid: true });
  });

  it("allows HAVING clause", () => {
    expect(validateSQL("SELECT status, COUNT(*) FROM orders GROUP BY status HAVING COUNT(*) > 5")).toEqual({ valid: true });
  });

  it("allows DISTINCT", () => {
    expect(validateSQL("SELECT DISTINCT name FROM users")).toEqual({ valid: true });
  });

  it("allows ORDER BY", () => {
    expect(validateSQL("SELECT * FROM users ORDER BY created_at DESC")).toEqual({ valid: true });
  });

  it("allows UNION", () => {
    expect(validateSQL("SELECT name FROM users UNION SELECT name FROM admins")).toEqual({ valid: true });
  });

  it("handles whitespace and trimming", () => {
    expect(validateSQL("  SELECT * FROM users  ")).toEqual({ valid: true });
  });

  // === BLOCKED QUERIES ===

  it("blocks INSERT", () => {
    const result = validateSQL("INSERT INTO users (name) VALUES ('test')");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Only SELECT queries are allowed");
  });

  it("blocks UPDATE", () => {
    const result = validateSQL("UPDATE users SET name = 'test'");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Only SELECT queries are allowed");
  });

  it("blocks DELETE", () => {
    const result = validateSQL("DELETE FROM users WHERE id = 1");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Only SELECT queries are allowed");
  });

  it("blocks DROP TABLE", () => {
    const result = validateSQL("DROP TABLE users");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Only SELECT queries are allowed");
  });

  it("blocks ALTER TABLE", () => {
    const result = validateSQL("ALTER TABLE users ADD COLUMN age INT");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Only SELECT queries are allowed");
  });

  it("blocks TRUNCATE", () => {
    const result = validateSQL("TRUNCATE TABLE users");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Only SELECT queries are allowed");
  });

  it("blocks CREATE", () => {
    const result = validateSQL("CREATE TABLE evil (id INT)");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Only SELECT queries are allowed");
  });

  it("blocks GRANT", () => {
    const result = validateSQL("GRANT ALL ON users TO evil");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Only SELECT queries are allowed");
  });

  it("blocks multiple statements (SQL injection)", () => {
    const result = validateSQL("SELECT * FROM users; DROP TABLE users;");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Multiple statements");
  });

  it("blocks SELECT with hidden DELETE in second statement", () => {
    const result = validateSQL("SELECT * FROM users; DELETE FROM users;");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Multiple statements");
  });

  it("blocks SELECT INTO (data exfiltration via keyword)", () => {
    // "COPY" is a blocked keyword
    const result = validateSQL("SELECT * FROM users WHERE COPY = 1");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("COPY");
  });

  it("blocks EXECUTE keyword inside SELECT", () => {
    const result = validateSQL("SELECT EXECUTE('something') FROM users");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("EXECUTE");
  });

  it("blocks empty input", () => {
    const result = validateSQL("");
    expect(result.valid).toBe(false);
  });

  it("blocks random text", () => {
    const result = validateSQL("hello world");
    expect(result.valid).toBe(false);
    expect(result.error).toContain("Only SELECT queries are allowed");
  });

  // === allowWrites option ===

  it("allows INSERT when allowWrites is true", () => {
    expect(validateSQL("INSERT INTO users (name) VALUES ('test')", { allowWrites: true })).toEqual({
      valid: true,
    });
  });

  it("allows DELETE when allowWrites is true", () => {
    expect(validateSQL("DELETE FROM users", { allowWrites: true })).toEqual({ valid: true });
  });

  it("allows DROP when allowWrites is true", () => {
    expect(validateSQL("DROP TABLE users", { allowWrites: true })).toEqual({ valid: true });
  });

  it("blocks by default when allowWrites is not specified", () => {
    expect(validateSQL("DELETE FROM users").valid).toBe(false);
  });

  it("blocks when allowWrites is explicitly false", () => {
    expect(validateSQL("DELETE FROM users", { allowWrites: false }).valid).toBe(false);
  });
});

describe("ensureLimit", () => {
  it("adds LIMIT when missing", () => {
    expect(ensureLimit("SELECT * FROM users")).toBe("SELECT * FROM users LIMIT 1000");
  });

  it("adds custom LIMIT when missing", () => {
    expect(ensureLimit("SELECT * FROM users", 500)).toBe("SELECT * FROM users LIMIT 500");
  });

  it("preserves existing LIMIT", () => {
    expect(ensureLimit("SELECT * FROM users LIMIT 10")).toBe("SELECT * FROM users LIMIT 10");
  });

  it("preserves existing LIMIT with different case", () => {
    expect(ensureLimit("SELECT * FROM users limit 50")).toBe("SELECT * FROM users limit 50");
  });

  it("strips trailing semicolon", () => {
    expect(ensureLimit("SELECT * FROM users;")).toBe("SELECT * FROM users LIMIT 1000");
  });

  it("strips trailing semicolon when LIMIT exists", () => {
    expect(ensureLimit("SELECT * FROM users LIMIT 10;")).toBe("SELECT * FROM users LIMIT 10");
  });

  it("trims whitespace", () => {
    expect(ensureLimit("  SELECT * FROM users  ")).toBe("SELECT * FROM users LIMIT 1000");
  });

  it("handles complex queries", () => {
    const sql = "SELECT u.name, COUNT(*) FROM users u JOIN orders o ON u.id = o.user_id GROUP BY u.name ORDER BY COUNT(*) DESC";
    expect(ensureLimit(sql)).toBe(sql + " LIMIT 1000");
  });

  it("does not double-add LIMIT", () => {
    const sql = "SELECT * FROM users LIMIT 1000";
    expect(ensureLimit(sql)).toBe(sql);
  });

  it("uses default maxRows of 1000", () => {
    expect(ensureLimit("SELECT 1")).toBe("SELECT 1 LIMIT 1000");
  });
});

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
    // Postgres only: with no dialect, MySQL and SQLite lexings do not treat $$ as a quote and
    // see DELETE, which is the same reading that catches "SELECT 1 AS $$, SLEEP(5) AS $$".
    expect(validateSQL("SELECT $$DELETE everything$$ AS note", { dialect: "postgresql" })).toEqual({ valid: true });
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

// Regressions for bypasses reproduced against real Postgres 17 and MariaDB 12 servers.
describe("lexer bypass regressions", () => {
  const rejects = (sql: string, dialect?: "postgresql" | "mysql" | "sqlite") =>
    expect(validateSQL(sql, { dialect }).valid).toBe(false);

  describe("1. postgres escape strings", () => {
    it.each([
      String.raw`SELECT E'\''; COMMIT; DROP TABLE victim; -- '`,
      String.raw`SELECT E'\'' AS a, pg_sleep(2) -- '`,
    ])("rejects %s", (sql) => {
      rejects(sql);
      rejects(sql, "postgresql");
    });

    it("ensureLimit appends LIMIT outside the comment after an escape string", () => {
      expect(ensureLimit("SELECT * FROM victim WHERE name <> E'O\\'Brien' -- note", 10, "postgresql"))
        .toBe("SELECT * FROM victim WHERE name <> E'O\\'Brien' LIMIT 10");
    });

    it("does not treat an identifier ending in E as an escape prefix", () => {
      expect(maskSql(String.raw`SELECT typE'a\' , pg_sleep(1) -- '`, "postgresql")).toContain("pg_sleep(1)");
    });
  });

  describe("2. nested block comments", () => {
    it("rejects a statement hidden after a nested comment", () => {
      rejects("SELECT 1 /* /* */ '*/ ; COMMIT; DROP TABLE victim; -- '");
      rejects("SELECT 1 /* /* */ '*/ ; COMMIT; DROP TABLE victim; -- '", "postgresql");
    });

    it("stripComments removes a nested comment entirely", () => {
      expect(stripComments("SELECT /* a /* b */ c */ 1", "postgresql")).not.toContain("c */");
    });
  });

  describe("3. mysql line comments", () => {
    it.each([
      "SELECT 1 # '\n, SLEEP(2) -- '",
      "SELECT 2--1, SLEEP(2)",
      "SELECT 2--1 INTO OUTFILE '/tmp/x'",
    ])("rejects %j with mysql", (sql) => rejects(sql, "mysql"));

    it("ensureLimit strips a # comment", () => {
      expect(ensureLimit("SELECT * FROM t # note", 10, "mysql")).toBe("SELECT * FROM t LIMIT 10");
    });

    it("ends postgres line comments at a carriage return", () => {
      rejects("SELECT 1 -- x\r, pg_sleep(2)", "postgresql");
    });
  });

  describe("4. mysql executable comments", () => {
    it.each([
      "SELECT 1 /*! , '*/' , SLEEP(2) */",
      "SELECT 1 /*M! , sleep(1) */",
      "SELECT 1 /*!80000 , sleep(1) */",
    ])("rejects %s with mysql", (sql) => rejects(sql, "mysql"));

    it("lexes the body as code, respecting strings", () => {
      expect(maskSql("SELECT 1 /*! , '*/' , SLEEP(2) */", "mysql")).toContain("SLEEP(2)");
    });

    it("rejects a versioned comment whose end is hidden by a string (skipped by newer-version checks)", () => {
      rejects("SELECT 1 /*!99999 '*/ , SLEEP(2) -- ' */", "mysql");
    });

    it("allows a harmless executable comment", () => {
      expect(validateSQL("SELECT /*!40001 SQL_NO_CACHE */ * FROM t", { dialect: "mysql" })).toEqual({ valid: true });
    });
  });

  describe("5. optimizer hints", () => {
    it.each([
      "SELECT /*+ MAX_EXECUTION_TIME(86400000) */ * FROM t",
      "SELECT /*+ SET_VAR(sort_buffer_size = 16M) */ * FROM t",
    ])("rejects %s", (sql) => {
      rejects(sql);
      rejects(sql, "mysql");
    });

    it("allows an index hint", () => {
      expect(validateSQL("SELECT /*+ INDEX(t idx) */ * FROM t")).toEqual({ valid: true });
      expect(validateSQL("SELECT /*+ INDEX(t idx) */ * FROM t", { dialect: "mysql" })).toEqual({ valid: true });
    });

    it("rejects a hint whose end is hidden by a quote", () => {
      rejects("SELECT /*+ ' */ 1, SLEEP(2) -- ' */ 1", "mysql");
    });
  });

  describe("6. functions that run a SQL string or have side effects", () => {
    it.each([
      ["SELECT query_to_xml('SELECT pg_sleep(2)', true, false, '')", "query_to_xml"],
      ["SELECT * FROM ts_stat('SELECT 1')", "ts_stat"],
      ["SELECT cursor_to_xml('c', 1, false, false, '')", "cursor_to_xml"],
      ["SELECT query_to_xml_and_xmlschema('SELECT 1', true, false, '')", "query_to_xml_and_xmlschema"],
      ["SELECT pg_switch_wal()", "pg_switch_wal"],
      ["SELECT pg_stat_reset_shared('wal')", "pg_stat_reset_shared"],
      ["SELECT pg_create_restore_point('x')", "pg_create_restore_point"],
      ["SELECT pg_logical_emit_message(true, 'x', 'y')", "pg_logical_emit_message"],
      ["SELECT pg_create_logical_replication_slot('s', 'pgoutput')", "pg_create_logical_replication_slot"],
      ["SELECT pg_drop_replication_slot('s')", "pg_drop_replication_slot"],
      ["SELECT pg_replication_origin_create('o')", "pg_replication_origin_create"],
      ["SELECT SOURCE_POS_WAIT('f', 4)", "SOURCE_POS_WAIT"],
      ["SELECT MASTER_POS_WAIT('f', 4)", "MASTER_POS_WAIT"],
    ])("rejects %s", (sql, fn) => {
      const result = validateSQL(sql);
      expect(result.valid).toBe(false);
      expect(result.error).toContain(fn);
    });
  });

  describe("7. unknown dialect and mysql backslash modes", () => {
    it("rejects a mysql function hidden in pg dollar quotes when no dialect is given", () => {
      rejects("SELECT 1 AS $$, SLEEP(5) AS $$");
    });

    it("rejects with mysql when NO_BACKSLASH_ESCAPES would expose the function", () => {
      rejects("SELECT 'a\\' , SLEEP(2) -- '", "mysql");
    });

    it("rejects a pg function hidden behind an identifier ending in $", () => {
      rejects("SELECT 1 AS a1$$, pg_sleep(2) AS x, $$ $$", "postgresql");
    });
  });

  describe("8. sqlite bracket identifiers and variables", () => {
    it("rejects a function hidden by a quote inside a bracket identifier", () => {
      rejects("SELECT 1 AS [x'], 'b' AS y, load_extension('x') AS hidden -- ']", "sqlite");
      rejects("SELECT 1 AS [x'], 'b' AS y, load_extension('x') AS hidden -- ']");
    });

    it("keeps bracket identifier contents visible", () => {
      expect(maskSql("SELECT [load_extension]('x')", "sqlite")).toContain("load_extension");
    });

    it("rejects a function hidden by a quote inside a TCL-style variable", () => {
      rejects("SELECT $a(') , load_extension('x') -- '", "sqlite");
    });
  });

  describe("9. false positives", () => {
    it("allows leading parentheses", () => {
      expect(validateSQL("(SELECT a FROM x) UNION (SELECT a FROM y)")).toEqual({ valid: true });
    });

    it("treats double quotes as strings in mysql", () => {
      expect(validateSQL('SELECT * FROM logs WHERE action = "delete"', { dialect: "mysql" })).toEqual({ valid: true });
    });

    it("still sees a double-quoted name used as a function call in mysql", () => {
      rejects('SELECT "SLEEP"(2)', "mysql");
    });
  });

  describe("10. ensureLimit", () => {
    it("keeps a trailing FETCH FIRST n ROWS ONLY within maxRows", () => {
      expect(ensureLimit("SELECT * FROM t FETCH FIRST 5 ROWS ONLY", 10)).toBe("SELECT * FROM t FETCH FIRST 5 ROWS ONLY");
      expect(ensureLimit("SELECT * FROM t OFFSET 2 ROWS FETCH NEXT ROW ONLY", 10))
        .toBe("SELECT * FROM t OFFSET 2 ROWS FETCH NEXT ROW ONLY");
    });

    it("lowers a FETCH larger than maxRows", () => {
      expect(ensureLimit("SELECT * FROM t FETCH NEXT 5000 ROWS ONLY", 10)).toBe("SELECT * FROM t FETCH NEXT 10 ROWS ONLY");
    });

    it("replaces LIMIT ALL with LIMIT maxRows", () => {
      expect(ensureLimit("SELECT * FROM t LIMIT ALL", 10)).toBe("SELECT * FROM t LIMIT 10");
      expect(ensureLimit("SELECT * FROM t LIMIT ALL OFFSET 5", 10)).toBe("SELECT * FROM t LIMIT 10 OFFSET 5");
    });
  });

  it("rejects NUL characters", () => {
    rejects("SELECT 1 # \0, SLEEP(2)", "mysql");
  });
});

// Postgres with standard_conforming_strings = off reads backslash escapes in plain '...' strings.
describe("postgres standard_conforming_strings = off", () => {
  it.each([
    String.raw`SELECT 'a\' , pg_sleep(2) -- '`,
    // Hidden from the standard reading ('' is an escaped quote), exposed when \' is the escape.
    String.raw`SELECT 'a\'' , pg_sleep(2) -- '`,
    String.raw`SELECT 'a\''; COMMIT; DROP TABLE victim; -- '`,
  ])("rejects %s with postgresql and with an unknown dialect", (sql) => {
    expect(validateSQL(sql, { dialect: "postgresql" }).valid).toBe(false);
    expect(validateSQL(sql).valid).toBe(false);
  });

  it("still allows backslashes in normal postgres strings", () => {
    expect(validateSQL(String.raw`SELECT 'C:\path' AS p`, { dialect: "postgresql" })).toEqual({ valid: true });
    expect(validateSQL(String.raw`SELECT * FROM files WHERE path LIKE 'C:\\tmp\\%'`, { dialect: "postgresql" }))
      .toEqual({ valid: true });
  });
});

describe("prepareReadOnlySql", () => {
  it("validates and adds a LIMIT", () => {
    expect(prepareReadOnlySql("SELECT * FROM t", { maxRows: 10, dialect: "postgresql" }))
      .toEqual({ ok: true, sql: "SELECT * FROM t LIMIT 10" });
  });

  it("lowers an existing LIMIT", () => {
    expect(prepareReadOnlySql("SELECT * FROM t LIMIT 5000", { maxRows: 10, dialect: "mysql" }))
      .toEqual({ ok: true, sql: "SELECT * FROM t LIMIT 10" });
  });

  it("rejects the input with the validateSQL error", () => {
    expect(prepareReadOnlySql("DELETE FROM t", { maxRows: 10 })).toEqual({
      ok: false,
      error: validateSQL("DELETE FROM t").error,
    });
  });

  it("revalidates the rewritten SQL that is actually sent", () => {
    // The input passes: the quoted identifier is empty and the ";" is trailing. After
    // ensureLimit appends LIMIT, the ";" is no longer trailing and the rewrite fails the check.
    const sql = 'SELECT 1; ""';
    expect(validateSQL(sql, { dialect: "postgresql" })).toEqual({ valid: true });
    expect(validateSQL(ensureLimit(sql, 10, "postgresql"), { dialect: "postgresql" }).valid).toBe(false);

    const result = prepareReadOnlySql(sql, { maxRows: 10, dialect: "postgresql" });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/rewritten query was rejected: Multiple statements/);
  });

  it("skips the checks but keeps the LIMIT when writes are allowed", () => {
    expect(prepareReadOnlySql("DELETE FROM t", { maxRows: 10, allowWrites: true }))
      .toEqual({ ok: true, sql: "DELETE FROM t LIMIT 10" });
  });
});

describe("unterminated tokens", () => {
  it.each([
    ["postgresql", "SELECT 'abc", "string literal"],
    ["postgresql", 'SELECT "abc', "quoted identifier"],
    ["postgresql", "SELECT $$abc", "dollar-quoted string"],
    ["postgresql", "SELECT $tag$abc$$", "dollar-quoted string"],
    ["postgresql", "SELECT 1 /* abc", "block comment"],
    ["postgresql", "SELECT 1 /* a /* b */", "block comment"],
    ["postgresql", "SELECT E'abc\\'", "string literal"],
    ["mysql", "SELECT 'abc\\'", "string literal"],
    ["mysql", 'SELECT "abc', "string literal"],
    ["mysql", "SELECT `abc", "quoted identifier"],
    ["mysql", "SELECT 1 /*! abc", "block comment"],
    ["mysql", "SELECT 1 /*+ abc", "block comment"],
    ["sqlite", "SELECT 'abc", "string literal"],
    ["sqlite", "SELECT [abc", "bracket identifier"],
    ["sqlite", "SELECT 1 /* abc", "block comment"],
  ] as const)("%s rejects %s", (dialect, sql, token) => {
    expect(validateSQL(sql, { dialect })).toEqual({ valid: false, error: `Unterminated ${token}.` });
  });

  it("does not reject tokens that only a secondary lexing leaves open", () => {
    // Standard Postgres strings take no backslash escapes, so 'C:\' is closed.
    expect(validateSQL("SELECT 'C:\\'", { dialect: "postgresql" })).toEqual({ valid: true });
    expect(validateSQL("SELECT 'C:\\' AS p FROM t", { dialect: "postgresql" })).toEqual({ valid: true });
    // MySQL with NO_BACKSLASH_ESCAPES reads 'it\'s' differently, but the default mode closes it.
    expect(validateSQL("SELECT 'it\\'s'", { dialect: "mysql" })).toEqual({ valid: true });
  });

  it("keeps a trailing line comment without a newline valid", () => {
    for (const dialect of ["postgresql", "mysql", "sqlite", undefined] as const) {
      expect(validateSQL("SELECT 1 -- trailing note", { dialect })).toEqual({ valid: true });
    }
    expect(validateSQL("SELECT 1 # note", { dialect: "mysql" })).toEqual({ valid: true });
  });

  it("with an unknown dialect, rejects only when every lexing leaves a token open", () => {
    expect(validateSQL("SELECT 'abc").valid).toBe(false);
    expect(validateSQL("SELECT 'abc").error).toMatch(/^Unterminated/);
    // Closed in standard Postgres and SQLite, open only where backslashes escape.
    expect(validateSQL("SELECT 'C:\\'")).toEqual({ valid: true });
  });

  it("prepareReadOnlySql rejects an unterminated input", () => {
    expect(prepareReadOnlySql("SELECT 'abc", { maxRows: 10, dialect: "postgresql" })).toEqual({
      ok: false,
      error: "Unterminated string literal.",
    });
  });
});
