import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

/** The apps/web/src directory, resolved from this file. */
export const SRC_ROOT = fileURLToPath(new URL("../", import.meta.url));

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".css"];

/**
 * Returns `{ path, text }` for each source file under `dir`, with paths relative to the src folder.
 * Test files are included, so callers must skip them by name when a test would match its own text.
 */
export function readSourceFiles(dir: string): { path: string; text: string }[] {
  const names = readdirSync(dir, { recursive: true, encoding: "utf8" });
  const files: { path: string; text: string }[] = [];
  for (const name of names) {
    if (!SOURCE_EXTENSIONS.some((extension) => name.endsWith(extension))) {
      continue;
    }
    const absolute = join(dir, name);
    files.push({ path: relative(SRC_ROOT, absolute).split("\\").join("/"), text: readFileSync(absolute, "utf8") });
  }
  return files;
}
