import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { findBoundaryViolations } from "../lib/boundaries.mjs";

// Property 7: a relative import is reported exactly when it leaves the app directory.
// A file at apps/<app>/src/a/b.ts sits four segments deep. Each "../" removes one segment.
// The app root is two segments deep, so three or more "../" leave the app.
describe("boundary property", () => {
  it("Property 7: reports a relative import exactly when it leaves the app", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 8 }),
        fc.constantFrom("apps/web", "apps/api"),
        (ups, appRoot) => {
          const specifier = (ups === 0 ? "./" : "../".repeat(ups)) + "x";
          const violations = findBoundaryViolations([
            { path: `${appRoot}/src/a/b.ts`, source: `import "${specifier}";` },
          ]);
          expect(violations.length > 0).toBe(ups >= 3);
        },
      ),
    );
  });
});
