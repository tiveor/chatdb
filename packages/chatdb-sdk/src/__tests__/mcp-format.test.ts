import { describe, it, expect } from "vitest";
import { clipText, formatRows } from "../mcp/format.js";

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

  it("flattens a lone carriage return", () => {
    const out = formatRows(["v"], [{ v: "a\rb\r\nc" }]);
    expect(out.text.split("\n")).toHaveLength(3);
    expect(out.text).not.toContain("\r");
    expect(out.text.split("\n")[2]).toBe("| a b c |");
  });

  it("escapes backslashes before pipes so a cell holding \\| keeps the row intact", () => {
    const out = formatRows(["a", "b"], [{ a: "x\\|y", b: "z\\" }]);
    // x\|y -> x\\\|y (escaped backslash, escaped pipe); z\ -> z\\.
    expect(out.text.split("\n")[2]).toBe("| x\\\\\\|y | z\\\\ |");
    // Unescaped pipes (not preceded by an odd run of backslashes) are exactly the 3 separators.
    const separators = out.text.split("\n")[2].match(/(?<!\\)(?:\\\\)*\|/g) ?? [];
    expect(separators).toHaveLength(3);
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

  it("keeps the header within the byte budget and reports omitted columns", () => {
    const columns = Array.from({ length: 1500 }, (_, i) => `c${i}_${"x".repeat(150)}`);
    const rowsIn = [Object.fromEntries(columns.map((c) => [c, "d".repeat(100)]))];
    const out = formatRows(columns, rowsIn, { maxBytes: 40_000 });
    expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(40_000);
    expect(out.omittedColumns).toBeGreaterThan(0);
    expect(out.omittedColumns).toBeLessThan(1500);
    expect(out.text).toContain(`(${out.omittedColumns} more column(s) not shown`);
    expect(out.shownRows).toBe(1);
    expect(out.truncated).toBe(false);
  });

  it("keeps an empty wide result within the byte budget", () => {
    const columns = Array.from({ length: 1500 }, (_, i) => `c${i}_${"x".repeat(150)}`);
    const out = formatRows(columns, [], { maxBytes: 10_000 });
    expect(Buffer.byteLength(out.text)).toBeLessThanOrEqual(10_000);
    expect(out.text).toContain("(no rows)");
  });

  it("does not report omitted columns when the header fits", () => {
    expect(formatRows(["a", "b"], [{ a: 1, b: 2 }]).omittedColumns).toBe(0);
  });

  it("handles empty results", () => {
    expect(formatRows(["a"], []).text).toBe("| a |\n| --- |\n(no rows)");
  });
});

describe("clipText", () => {
  it("returns short text unchanged", () => {
    expect(clipText("hello", 100)).toBe("hello");
  });

  it("cuts long text to the byte budget with a marker", () => {
    const out = clipText("é".repeat(5000), 2048);
    expect(Buffer.byteLength(out)).toBeLessThanOrEqual(2048);
    expect(out.endsWith("…(truncated)")).toBe(true);
    expect(out).not.toContain("\uFFFD");
  });
});
