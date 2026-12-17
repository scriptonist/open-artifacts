import { describe, expect, it } from "vitest";
import { normalizeSafeRelativePath, toSlug } from "./ids.js";

describe("domain path & slug invariants", () => {
  it("normalizes clean relative paths", () => {
    expect(normalizeSafeRelativePath("index.html")).toBe("index.html");
    expect(normalizeSafeRelativePath("./assets/app.js")).toBe("assets/app.js");
    expect(normalizeSafeRelativePath("a/b/c.css")).toBe("a/b/c.css");
  });

  it("rejects traversal, absolute, encoded, and control-character paths", () => {
    const bad = [
      "",
      "/",
      "/etc/passwd",
      "../secret.txt",
      "a/../../secret.txt",
      "a\\b.js",
      "C:foo.html",
      "./A:",
      "./C:foo.html",
      "././C:/windows",
      "foo%2e%2e/bar",
      "foo%2fbar",
      "index.html\0.png",
      "dir/",
      "a//b.html",
      "."
    ];
    for (const p of bad) {
      expect(normalizeSafeRelativePath(p), `expected rejection for ${JSON.stringify(p)}`).toBeNull();
    }
  });

  it("generates valid slugs", () => {
    expect(toSlug("Q4 Revenue Dashboard!", "abc")).toBe("q4-revenue-dashboard-abc");
    expect(toSlug("!!!", "xyz")).toBe("artifact-xyz");
  });
});
