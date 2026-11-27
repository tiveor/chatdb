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
