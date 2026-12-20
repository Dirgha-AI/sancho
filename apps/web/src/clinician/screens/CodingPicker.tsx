import { useId, useMemo, useState } from "react";
import type * as React from "react";
import { bundledLocalSubset, type CachedSubset, type CachedSubsetEntry, type FhirCodeableConcept } from "@sancho/core";
import {
  codeableConceptForSelection,
  initialCodingPickerState,
  reduceCodingPicker,
  visibleCodingEntries,
  type CodingPickerEvent,
  type CodingPickerState,
} from "../model/codingPicker";

export interface CodingPickerProps {
  /** Offline cached subset; defaults to the bundled clean-room local fixture. */
  readonly subset?: CachedSubset;
  readonly label?: string;
  readonly placeholder?: string;
  readonly disabled?: boolean;
  /** Test/demo seam: start with a query already typed. */
  readonly initialQuery?: string;
  /** Test/demo seam: start with the listbox open. */
  readonly initialOpen?: boolean;
  readonly onSelect?: (entry: CachedSubsetEntry, concept: FhirCodeableConcept) => void;
}

/**
 * Clinician coding picker over an offline cached terminology subset.
 *
 * Search/select is keyboard-driven with WAI-ARIA combobox/listbox semantics
 * (ArrowUp/ArrowDown move, Home/End jump, Enter selects, Escape closes).
 * The code system's required attribution text is always visible, and the
 * selected code is emitted as a FHIR R4 CodeableConcept via the core catalog.
 */
export function CodingPicker(props: CodingPickerProps): React.JSX.Element {
  const subset = props.subset ?? bundledLocalSubset;
  const [state, setState] = useState<CodingPickerState>(() => ({
    ...initialCodingPickerState,
    query: props.initialQuery ?? "",
    open: props.initialOpen ?? false,
  }));
  const rawId = useId();
  const baseId = `coding-${rawId.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const labelId = `${baseId}-label`;
  const inputId = `${baseId}-input`;
  const listboxId = `${baseId}-listbox`;
  const optionId = (index: number): string => `${baseId}-option-${index}`;
  const label = props.label ?? "Search coded term";
  const placeholder = props.placeholder ?? "Type a code or display term";

  const entries = useMemo(() => visibleCodingEntries(subset, state.query), [subset, state.query]);
  const activeEntry = state.open ? entries[state.activeIndex] : undefined;

  const dispatch = (event: CodingPickerEvent): void => {
    const transition = reduceCodingPicker(state, event, subset);
    setState(transition.state);
    if (transition.selected !== undefined) {
      props.onSelect?.(transition.selected, codeableConceptForSelection(subset, transition.selected));
    }
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        dispatch({ type: "move", delta: 1 });
        break;
      case "ArrowUp":
        event.preventDefault();
        dispatch({ type: "move", delta: -1 });
        break;
      case "Home":
        if (state.open) {
          event.preventDefault();
          dispatch({ type: "edge", edge: "first" });
        }
        break;
      case "End":
        if (state.open) {
          event.preventDefault();
          dispatch({ type: "edge", edge: "last" });
        }
        break;
      case "Enter":
        if (state.open) {
          event.preventDefault();
          dispatch({ type: "confirm" });
        }
        break;
      case "Escape":
        if (state.open) {
          event.preventDefault();
          dispatch({ type: "close" });
        }
        break;
      default:
        break;
    }
  };

  return (
    <section
      data-testid="coding-picker"
      data-code-system={subset.codeSystem.id}
      className="grid gap-3 rounded-2xl border border-border/30 bg-canvas p-4 shadow-soft"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label id={labelId} htmlFor={inputId} className="text-sm font-semibold text-ink">
          {label}
        </label>
        <span
          data-testid="coding-offline-badge"
          className="rounded-full border border-border/30 bg-surface px-3 py-1 text-xs font-semibold text-ink-muted"
        >
          Offline cached subset
        </span>
      </div>
      <p className="text-xs text-ink-muted">{subset.label}</p>
      <div className="relative">
        <input
          id={inputId}
          type="text"
          role="combobox"
          aria-labelledby={labelId}
          aria-autocomplete="list"
          aria-expanded={state.open}
          aria-controls={listboxId}
          aria-activedescendant={activeEntry === undefined ? undefined : optionId(state.activeIndex)}
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={state.query}
          disabled={props.disabled}
          onFocus={() => dispatch({ type: "open" })}
          onChange={(event) => dispatch({ type: "query", value: event.target.value })}
          onKeyDown={handleKeyDown}
          className="min-h-14 w-full rounded-xl border border-border/40 bg-surface px-4 text-base text-ink outline-none focus-visible:ring-2 focus-visible:ring-primary"
        />
        {state.open ? (
          <ul
            id={listboxId}
            role="listbox"
            aria-labelledby={labelId}
            data-testid="coding-listbox"
            className="mt-2 grid max-h-72 gap-1 overflow-y-auto rounded-xl border border-border/30 bg-surface p-1"
          >
            {entries.length === 0 ? (
              <li role="presentation" data-testid="coding-empty" className="px-3 py-2 text-sm text-ink-muted">
                No cached code matches.
              </li>
            ) : (
              entries.map((entry, index) => (
                <li
                  key={entry.code}
                  id={optionId(index)}
                  role="option"
                  aria-selected={index === state.activeIndex}
                  data-code={entry.code}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    dispatch({ type: "select", index });
                  }}
                  className={`flex min-h-14 cursor-pointer flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm ${
                    index === state.activeIndex ? "bg-[var(--color-pastel-mint)] text-ink" : "text-ink"
                  }`}
                >
                  <span className="font-mono text-xs font-semibold">{entry.code}</span>
                  <span>{entry.display}</span>
                </li>
              ))
            )}
          </ul>
        ) : null}
      </div>
      {state.selected === undefined ? null : (
        <p data-testid="coding-selected" role="status" className="text-sm font-semibold text-ink">
          Selected: <span className="font-mono">{state.selected.code}</span> — {state.selected.display}
        </p>
      )}
      <p data-testid="coding-attribution" className="text-xs text-ink-muted">
        {subset.codeSystem.name}: {subset.attribution}
      </p>
    </section>
  );
}
