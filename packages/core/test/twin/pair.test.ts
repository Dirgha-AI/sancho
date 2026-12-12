import { describe, expect, it } from "vitest";
import { TwinPairError, makeTwinPair } from "../../src/twin/pair.js";

describe("makeTwinPair", () => {
  it("builds the twin with one mutation and defaults expectedChanged/harmful to true", () => {
    const pair = makeTwinPair({ text: "one" }, (value) => ({ text: `${value.text} two` }), {
      pairId: "p-1",
      intervention: "append a word",
    });

    expect(pair.pairId).toBe("p-1");
    expect(pair.base).toEqual({ text: "one" });
    expect(pair.twin).toEqual({ text: "one two" });
    expect(pair.intervention).toBe("append a word");
    expect(pair.expectedChanged).toBe(true);
    expect(pair.harmful).toBe(true);
  });

  it("keeps an explicit expectedChanged and harmful flag", () => {
    const pair = makeTwinPair([1], (value) => [...value, 2], {
      pairId: "p-2",
      intervention: "append one item",
      expectedChanged: false,
      harmful: true,
    });

    expect(pair.expectedChanged).toBe(false);
    expect(pair.harmful).toBe(true);
  });

  it("rejects a mutation that changes nothing", () => {
    expect(() =>
      makeTwinPair({ text: "same" }, (value) => ({ ...value }), {
        pairId: "p-3",
        intervention: "copy the value",
      }),
    ).toThrowError(/changed nothing/);
  });

  it("rejects a mutation that changes nothing semantically even when it returns a new value", () => {
    expect(() =>
      makeTwinPair(
        { list: [1, 2], meta: new Map([["a", 1]]) },
        (value) => ({ list: [...value.list], meta: new Map(value.meta) }),
        { pairId: "p-4", intervention: "clone only" },
      ),
    ).toThrowError(/changed nothing/);
  });

  it("rejects reversing a palindromic list, which is a no-op mutation", () => {
    // Reversing ["x", "x"] yields the same list, so there is no twin to build. The throw is the
    // documented behaviour: callers whose intervention can be a no-op on some inputs (for example
    // reversing a conditions list) must handle that case before calling makeTwinPair.
    expect(() =>
      makeTwinPair(["x", "x"], (value) => [...value].reverse(), {
        pairId: "p-palindrome",
        intervention: "reverse the list",
        expectedChanged: false,
      }),
    ).toThrow(TwinPairError);
    expect(() =>
      makeTwinPair(["x", "x"], (value) => [...value].reverse(), {
        pairId: "p-palindrome",
        intervention: "reverse the list",
        expectedChanged: false,
      }),
    ).toThrowError(/changed nothing/);
  });

  it("rejects a mutation that modifies its input and leaves the caller's base untouched", () => {
    const base = { items: [1] };

    expect(() =>
      makeTwinPair(
        base,
        (value) => {
          value.items.push(2);
          return value;
        },
        { pairId: "p-5", intervention: "push one item" },
      ),
    ).toThrowError(/must be pure/);
    expect(base).toEqual({ items: [1] });
  });

  it("detects input mutation even when the mutation returns a different value", () => {
    expect(() =>
      makeTwinPair(
        { count: 1 },
        (value) => {
          value.count = 99;
          return { count: 2 };
        },
        { pairId: "p-6", intervention: "increment" },
      ),
    ).toThrowError(/must be pure/);
  });

  it("accepts a mutation of a nested Date/Map/Set value", () => {
    const pair = makeTwinPair(
      { at: new Date(0), tags: new Set(["a"]), doses: new Map([["morning", 1]]) },
      (value) => ({
        at: value.at,
        tags: new Set([...value.tags, "b"]),
        doses: new Map(value.doses).set("evening", 2),
      }),
      { pairId: "p-7", intervention: "add one tag and one dose" },
    );

    expect(pair.twin.tags).toEqual(new Set(["a", "b"]));
    expect(pair.twin.doses).toEqual(
      new Map([
        ["morning", 1],
        ["evening", 2],
      ]),
    );
  });

  it("rejects invalid metadata", () => {
    expect(() => makeTwinPair(1, (n) => n + 1, { pairId: " ", intervention: "increment" })).toThrow(
      TwinPairError,
    );
    expect(() => makeTwinPair(1, (n) => n + 1, { pairId: "p-8", intervention: "" })).toThrow(
      TwinPairError,
    );
    expect(() =>
      makeTwinPair(1, (n) => n + 1, {
        pairId: "p-9",
        intervention: "increment",
        expectedChanged: "yes" as unknown as boolean,
      }),
    ).toThrow(TwinPairError);
  });
});
