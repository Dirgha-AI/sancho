import { describe, expect, it } from "vitest";
import { bundledLocalSubset, loadCachedSubset } from "@sancho/core";
import {
  codeableConceptForSelection,
  initialCodingPickerState,
  reduceCodingPicker,
  visibleCodingEntries,
  type CodingPickerState,
} from "./codingPicker";

function openWithQuery(query: string): CodingPickerState {
  return { query, open: true, activeIndex: 0 };
}

describe("coding picker keyboard state machine", () => {
  it("starts closed with an empty query", () => {
    expect(initialCodingPickerState).toEqual({ query: "", open: false, activeIndex: 0 });
  });

  it("typing opens the listbox and filters the offline subset", () => {
    const transition = reduceCodingPicker(initialCodingPickerState, { type: "query", value: "fever" }, bundledLocalSubset);
    expect(transition.state).toEqual({ query: "fever", open: true, activeIndex: 0, selected: undefined });
    expect(transition.selected).toBeUndefined();
    expect(visibleCodingEntries(bundledLocalSubset, "fever").map((entry) => entry.code)).toEqual(["LOCAL-FEVER"]);
  });

  it("ArrowDown opens a closed picker at the first entry and wraps at the end", () => {
    const opened = reduceCodingPicker(initialCodingPickerState, { type: "move", delta: 1 }, bundledLocalSubset);
    expect(opened.state).toMatchObject({ open: true, activeIndex: 0 });

    const last = reduceCodingPicker({ query: "", open: true, activeIndex: 4 }, { type: "move", delta: 1 }, bundledLocalSubset);
    expect(last.state.activeIndex).toBe(0);
  });

  it("ArrowUp opens a closed picker at the last entry and wraps at the start", () => {
    const opened = reduceCodingPicker(initialCodingPickerState, { type: "move", delta: -1 }, bundledLocalSubset);
    expect(opened.state).toMatchObject({ open: true, activeIndex: 4 });

    const first = reduceCodingPicker({ query: "", open: true, activeIndex: 0 }, { type: "move", delta: -1 }, bundledLocalSubset);
    expect(first.state.activeIndex).toBe(4);
  });

  it("Home/End jump to the first/last filtered entry", () => {
    const state = openWithQuery("synthetic");
    expect(reduceCodingPicker(state, { type: "edge", edge: "last" }, bundledLocalSubset).state.activeIndex).toBe(4);
    expect(
      reduceCodingPicker({ ...state, activeIndex: 4 }, { type: "edge", edge: "first" }, bundledLocalSubset).state.activeIndex,
    ).toBe(0);
  });

  it("Enter selects the active entry, closes the list and reports the selected code", () => {
    const state = { query: "cough", open: true, activeIndex: 0 };
    const transition = reduceCodingPicker(state, { type: "confirm" }, bundledLocalSubset);
    expect(transition.selected).toEqual({
      code: "LOCAL-COUGH",
      display: "Synthetic fixture term: cough",
      factKey: "cough",
    });
    expect(transition.state).toMatchObject({
      query: "Synthetic fixture term: cough",
      open: false,
      selected: transition.selected,
    });
  });

  it("Enter on an empty result set or closed picker does nothing", () => {
    const empty = reduceCodingPicker({ query: "zzz", open: true, activeIndex: 0 }, { type: "confirm" }, bundledLocalSubset);
    expect(empty.selected).toBeUndefined();
    expect(empty.state.open).toBe(true);

    const closed = reduceCodingPicker(initialCodingPickerState, { type: "confirm" }, bundledLocalSubset);
    expect(closed.selected).toBeUndefined();
    expect(closed.state).toEqual(initialCodingPickerState);
  });

  it("Escape closes the listbox without changing the selection", () => {
    const transition = reduceCodingPicker(openWithQuery("fever"), { type: "close" }, bundledLocalSubset);
    expect(transition.state.open).toBe(false);
    expect(transition.state.query).toBe("fever");
  });

  it("mouse selection picks the clicked option and ignores out-of-range indexes", () => {
    const selected = reduceCodingPicker({ query: "", open: true, activeIndex: 0 }, { type: "select", index: 2 }, bundledLocalSubset);
    expect(selected.selected?.code).toBe("LOCAL-CHEST-PAIN");
    expect(selected.state).toMatchObject({ open: false, query: "Synthetic fixture term: chest pain" });

    const ignored = reduceCodingPicker({ query: "", open: true, activeIndex: 0 }, { type: "select", index: 99 }, bundledLocalSubset);
    expect(ignored.selected).toBeUndefined();
  });

  it("a new query clears the previous selection", () => {
    const selected = reduceCodingPicker(openWithQuery("fever"), { type: "confirm" }, bundledLocalSubset).state;
    expect(selected.selected?.code).toBe("LOCAL-FEVER");
    const next = reduceCodingPicker(selected, { type: "query", value: "c" }, bundledLocalSubset);
    expect(next.state.selected).toBeUndefined();
    expect(next.state.open).toBe(true);
  });

  it("builds a FHIR CodeableConcept from the selected cached entry via the catalog", () => {
    const entry = bundledLocalSubset.entries[0]!;
    expect(codeableConceptForSelection(bundledLocalSubset, entry)).toEqual({
      coding: [
        {
          system: "urn:sancho:terminology:local-fixture",
          code: "LOCAL-FEVER",
          display: "Synthetic fixture term: fever",
        },
      ],
    });
  });

  it("uses the code system metadata of an attributed operator-cached LOINC subset", () => {
    const registerAttribution =
      "This product includes material from LOINC, copyright Regenstrief Institute, Inc. LOINC is a registered trademark of Regenstrief Institute, Inc. See https://loinc.org/kb/license.";
    const subset = loadCachedSubset({
      format: "sancho-terminology-subset@1",
      fixture: true,
      cleanRoom: true,
      label: "Synthetic LOINC test subset",
      codeSystemId: "loinc",
      source: "test-only",
      licence: "LOINC License",
      attribution: registerAttribution,
      redistributionAllowed: true,
      entries: [{ code: "8867-4", display: "Synthetic fixture term: heart rate" }],
    });
    const concept = codeableConceptForSelection(subset, subset.entries[0]!);
    expect(concept.coding[0]).toEqual({
      system: "http://loinc.org",
      code: "8867-4",
      display: "Synthetic fixture term: heart rate",
    });
  });
});
