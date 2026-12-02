import { describe, it, expect } from "vitest";
import { redactSecrets, redactUrl } from "../utils/redact.js";

describe("redactUrl", () => {
  it.each([
    ["postgresql://user:secret@host:5432/db", "postgresql://user:***@host:5432/db"],
    ["pg://alice:S3cretPW@127.0.0.1:55432/app", "pg://alice:***@127.0.0.1:55432/app"],
    ["mysql://root:root@127.0.0.1:3306/chatdb_test?ssl=true", "mysql://root:***@127.0.0.1:3306/chatdb_test?ssl=true"],
    // Unencoded delimiters inside the password.
    ["postgresql://user:pa/ss@host/db", "postgresql://user:***@host/db"],
    ["postgresql://user:p@ss@host/db", "postgresql://user:***@host/db"],
    ["postgresql://user:12/ss@host/db", "postgresql://user:***@host/db"],
    ["postgresql://user:p?ss@host/db", "postgresql://user:***@host/db"],
    ["postgresql://user:p#ss@host/db", "postgresql://user:***@host/db"],
    ["postgresql://user:p:ss@host/db", "postgresql://user:***@host/db"],
    ["postgresql://user:p%40ss@host/db", "postgresql://user:***@host/db"],
    ["postgresql://user:@host/db", "postgresql://user:***@host/db"],
    // Not a URL that parses at all.
    ["postgresql://us er:p ss@ho st/db", "postgresql://us er:***@ho st/db"],
  ])("redacts %s", (input, expected) => {
    expect(redactUrl(input)).toBe(expected);
    expect(redactUrl(input)).not.toMatch(/secret|S3cretPW|pa\/ss|p@ss|p\?ss|p#ss|p:ss|p%40ss|p ss/);
  });

  it("hides the user part too when it holds URL delimiters", () => {
    expect(redactUrl("postgresql://us/er:pw@host/db")).toBe("postgresql://***@host/db");
  });

  it("leaves URLs and paths without a password unchanged", () => {
    expect(redactUrl("./file.sqlite")).toBe("./file.sqlite");
    expect(redactUrl("/abs/path/my@file.db")).toBe("/abs/path/my@file.db");
    expect(redactUrl("postgresql://host:5432/db")).toBe("postgresql://host:5432/db");
    expect(redactUrl("postgresql://alice@host/db")).toBe("postgresql://alice@host/db");
  });
});

describe("redactSecrets", () => {
  it("removes the URL and the password from free text", () => {
    const url = "postgresql://alice:S3cretPW@host/db";
    expect(redactSecrets(`Cannot detect database dialect from: ${url}`, url)).toBe(
      "Cannot detect database dialect from: postgresql://alice:***@host/db",
    );
    expect(redactSecrets("auth failed for password S3cretPW", url)).toBe("auth failed for password ***");
  });

  it("removes the decoded form of a percent-encoded password", () => {
    const url = "postgresql://alice:p%40ssw0rd@host/db";
    expect(redactSecrets("bad password p@ssw0rd", url)).toBe("bad password ***");
  });
});
