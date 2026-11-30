import { describe, expect, it } from "vitest";
import { SRC_ROOT, readSourceFiles } from "./source-scan";

const files = readSourceFiles(SRC_ROOT).filter((file) => !file.path.endsWith("ui/icons.test.ts"));

/** A Lucide import is any import or dynamic import whose module path names lucide. */
const LUCIDE_IMPORT = /(?:from|import\(|require\()\s*["'][^"']*lucide/i;
/** Icon fonts are @font-face rules whose family names say so. Text fonts such as Noto are allowed. */
const ICON_FONT_FACE = /@font-face[\s\S]*?font-family:\s*["']?[^;"'\n]*(icon|phosphor|material|awesome)/i;
/** Phosphor must be imported by name, one icon at a time. */
const PHOSPHOR_IMPORT = /import\s+([^'"]*?)\s+from\s+["']@phosphor-icons\/react["']/g;

describe("icons", () => {
  it("contains no Lucide import anywhere under apps/web/src", () => {
    const offenders = files.filter((file) => LUCIDE_IMPORT.test(file.text)).map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("contains no icon font face", () => {
    const offenders = files.filter((file) => ICON_FONT_FACE.test(file.text)).map((file) => file.path);
    expect(offenders).toEqual([]);
  });

  it("imports Phosphor icons by name, never as a namespace or default import", () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const match of file.text.matchAll(PHOSPHOR_IMPORT)) {
        const clause = (match[1] ?? "").trim();
        if (!clause.startsWith("{") || clause.includes("*")) {
          offenders.push(file.path);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("finds at least one Phosphor import, so the scan is not vacuous", () => {
    const used = files.some((file) => file.text.includes("@phosphor-icons/react"));
    expect(used).toBe(true);
  });
});
