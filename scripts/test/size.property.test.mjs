import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  AVATAR_CHUNK_LIMIT_BYTES,
  INITIAL_ROUTE_LIMIT_BYTES,
  evaluateSizes,
} from "../lib/size.mjs";

const sizes = fc.array(fc.integer({ min: 0, max: 400 * 1024 }), { maxLength: 8 });

// Property 5: size checks report exactly when the limits are exceeded.
describe("size property", () => {
  it("Property 5: initial route problem exactly when the total exceeds 200 KiB", () => {
    fc.assert(
      fc.property(sizes, (gzips) => {
        const total = gzips.reduce((sum, value) => sum + value, 0);
        const problems = evaluateSizes({
          initial: gzips.map((gzip, index) => ({ file: `f${index}.js`, gzip })),
          avatar: [],
        });
        expect(problems.length > 0).toBe(total > INITIAL_ROUTE_LIMIT_BYTES);
      }),
    );
  });

  it("Property 5: avatar problem exactly when that chunk exceeds 30 KiB", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 100 * 1024 }), (gzip) => {
        const problems = evaluateSizes({
          initial: [],
          avatar: [{ file: "avatar.js", gzip }],
        });
        expect(problems.length > 0).toBe(gzip > AVATAR_CHUNK_LIMIT_BYTES);
      }),
    );
  });
});
