import {
  buildCodeableConcept,
  searchCachedSubset,
  type CachedSubset,
  type CachedSubsetEntry,
  type FhirCodeableConcept,
} from "@sancho/core";

/** State for the clinician coding combobox. */
export interface CodingPickerState {
  readonly query: string;
  readonly open: boolean;
  readonly activeIndex: number;
  readonly selected?: CachedSubsetEntry;
}

export const initialCodingPickerState: CodingPickerState = {
  query: "",
  open: false,
  activeIndex: 0,
};

export type CodingPickerEvent =
  | { readonly type: "query"; readonly value: string }
  | { readonly type: "open" }
  | { readonly type: "close" }
  | { readonly type: "move"; readonly delta: number }
  | { readonly type: "edge"; readonly edge: "first" | "last" }
  | { readonly type: "confirm" }
  | { readonly type: "select"; readonly index: number };

export interface CodingPickerTransition {
  readonly state: CodingPickerState;
  readonly selected?: CachedSubsetEntry;
}

/** Visible entries for the current query, in deterministic subset order. */
export function visibleCodingEntries(subset: CachedSubset, query: string): readonly CachedSubsetEntry[] {
  return searchCachedSubset(subset, query);
}

function wrapIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return ((index % length) + length) % length;
}

/**
 * Pure keyboard/state machine for the coding combobox. The component dispatches
 * every key into this reducer, so ArrowUp/ArrowDown/Home/End/Enter/Escape and
 * click-selection behaviour are unit-testable without a DOM.
 */
export function reduceCodingPicker(
  state: CodingPickerState,
  event: CodingPickerEvent,
  subset: CachedSubset,
): CodingPickerTransition {
  const results = visibleCodingEntries(subset, state.query);

  switch (event.type) {
    case "query":
      return {
        state: { query: event.value, open: true, activeIndex: 0, selected: undefined },
      };
    case "open":
      return { state: { ...state, open: true } };
    case "close":
      return { state: { ...state, open: false } };
    case "move": {
      if (results.length === 0) {
        return { state: { ...state, open: true, activeIndex: 0 } };
      }
      if (!state.open) {
        return {
          state: {
            ...state,
            open: true,
            activeIndex: event.delta > 0 ? 0 : results.length - 1,
          },
        };
      }
      return {
        state: {
          ...state,
          open: true,
          activeIndex: wrapIndex(state.activeIndex + event.delta, results.length),
        },
      };
    }
    case "edge": {
      if (results.length === 0) {
        return { state: { ...state, open: true, activeIndex: 0 } };
      }
      return {
        state: {
          ...state,
          open: true,
          activeIndex: event.edge === "first" ? 0 : results.length - 1,
        },
      };
    }
    case "confirm": {
      if (!state.open || results.length === 0) return { state };
      const index = Math.min(Math.max(state.activeIndex, 0), results.length - 1);
      const entry = results[index];
      if (entry === undefined) return { state };
      return {
        state: { query: entry.display, open: false, activeIndex: index, selected: entry },
        selected: entry,
      };
    }
    case "select": {
      const entry = results[event.index];
      if (entry === undefined) return { state };
      return {
        state: { query: entry.display, open: false, activeIndex: event.index, selected: entry },
        selected: entry,
      };
    }
    default:
      return { state };
  }
}

/** Builds the FHIR CodeableConcept for the selected cached entry via the catalog. */
export function codeableConceptForSelection(
  subset: CachedSubset,
  entry: CachedSubsetEntry,
): FhirCodeableConcept {
  return buildCodeableConcept({
    codings: [
      {
        system: subset.codeSystem.system,
        code: entry.code,
        display: entry.display,
      },
    ],
  });
}
