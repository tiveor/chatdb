import { describe, it, expect, vi } from "vitest";
import { parseMcpArgs, redactUrl, silenceSqliteExperimentalWarning } from "../mcp/cli.js";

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

describe("silenceSqliteExperimentalWarning", () => {
  it("drops only the node:sqlite experimental warning", () => {
    const original = process.emitWarning;
    const spy = vi.fn();
    process.emitWarning = spy as unknown as typeof process.emitWarning;
    try {
      silenceSqliteExperimentalWarning();
      process.emitWarning("SQLite is an experimental feature and might change at any time", "ExperimentalWarning");
      expect(spy).not.toHaveBeenCalled();
      process.emitWarning("Something else is experimental", "ExperimentalWarning");
      process.emitWarning("SQLite thing", "DeprecationWarning");
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      process.emitWarning = original;
    }
  });
});
