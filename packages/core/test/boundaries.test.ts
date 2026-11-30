import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const srcDir = fileURLToPath(new URL("../src", import.meta.url));

/** Patterns that would give core a DOM, network, storage or provider dependency. */
const FORBIDDEN: readonly RegExp[] = [
  /\bwindow\b/,
  /\bdocument\./,
  /\bfetch\s*\(/,
  /\bXMLHttpRequest\b/,
  /\bWebSocket\b/,
  /\blocalStorage\b|\bsessionStorage\b|\bindexedDB\b|\bIndexedDB\b/,
  /\bnavigator\./,
  /from\s+["'](node:)?(fs|fs\/promises|http|https|net|child_process|dns|tls|os)["']/,
  /from\s+["'](react|react-dom|dexie|hono|@hono\/[\w-]+|vite|@sarvam[\w/-]*)["']/,
];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return sourceFiles(path);
    }
    return name.endsWith(".ts") ? [path] : [];
  });
}

describe("core boundaries", () => {
  it("has no DOM, network, storage or provider code in src", () => {
    const violations = sourceFiles(srcDir).flatMap((file) => {
      const text = readFileSync(file, "utf8");
      return FORBIDDEN.filter((pattern) => pattern.test(text)).map(
        (pattern) => `${relative(srcDir, file)} matches ${pattern.source}`,
      );
    });
    expect(violations).toEqual([]);
  });
});
