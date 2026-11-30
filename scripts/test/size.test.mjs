import { describe, expect, it } from "vitest";
import {
  AVATAR_CHUNK_LIMIT_BYTES,
  INITIAL_ROUTE_LIMIT_BYTES,
  evaluateSizes,
  gzipBytes,
  initialRouteFiles,
} from "../lib/size.mjs";

/** A synthetic Vite manifest with an entry, a shared chunk, CSS, a lazy chunk and an avatar chunk. */
const manifest = {
  "index.html": {
    file: "assets/index-a.js",
    name: "index",
    isEntry: true,
    css: ["assets/index-a.css"],
    imports: ["_shared.js"],
  },
  "_shared.js": { file: "assets/shared-b.js" },
  "src/lazy.tsx": { file: "assets/lazy-c.js", isEntry: true, imports: ["_shared.js"] },
  "src/avatar.tsx": { file: "assets/avatar-d.js", name: "avatar" },
};

describe("initialRouteFiles", () => {
  it("collects the entry, its static imports and CSS, but not dynamic chunks", () => {
    expect(initialRouteFiles(manifest).sort()).toEqual(
      ["assets/index-a.css", "assets/index-a.js", "assets/shared-b.js"].sort(),
    );
  });

  it("fails with a clear message when the index.html entry is missing", () => {
    expect(() => initialRouteFiles({})).toThrow(/npm run build/);
  });
});

describe("gzipBytes", () => {
  it("returns the gzip length of the input", () => {
    const data = new TextEncoder().encode("hello hello hello hello hello");
    expect(gzipBytes(data)).toBeGreaterThan(0);
    expect(gzipBytes(data)).toBeLessThan(data.length + 30);
  });
});

describe("evaluateSizes", () => {
  it("passes when the initial route and avatar chunks are within limits", () => {
    expect(
      evaluateSizes({
        initial: [{ file: "a.js", gzip: 100 }],
        avatar: [{ file: "avatar.js", gzip: AVATAR_CHUNK_LIMIT_BYTES }],
      }),
    ).toEqual([]);
  });

  it("reports an initial route over 200 KiB in total", () => {
    const problems = evaluateSizes({
      initial: [
        { file: "a.js", gzip: INITIAL_ROUTE_LIMIT_BYTES / 2 },
        { file: "b.js", gzip: INITIAL_ROUTE_LIMIT_BYTES / 2 + 1 },
      ],
      avatar: [],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/initial route/);
  });

  it("reports an avatar chunk over 30 KiB", () => {
    const problems = evaluateSizes({
      initial: [],
      avatar: [{ file: "assets/avatar-d.js", gzip: AVATAR_CHUNK_LIMIT_BYTES + 1 }],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/assets\/avatar-d\.js/);
  });
});
