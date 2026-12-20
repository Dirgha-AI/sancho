import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { bundledLocalSubset, loadCachedSubset } from "@sancho/core";
import { CodingPicker } from "./CodingPicker";

function visibleText(markup: string): string {
  return markup.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}

describe("CodingPicker", () => {
  it("renders an accessible closed combobox with label, offline badge and attribution", () => {
    const markup = renderToStaticMarkup(<CodingPicker />);
    expect(markup).toContain('role="combobox"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('aria-autocomplete="list"');
    expect(markup).toContain('aria-controls="');
    expect(markup).toContain("Search coded term");
    expect(markup).toContain("Offline cached subset");
    expect(markup).toContain("Clean-room local display-term fixture");
    expect(markup).toContain(bundledLocalSubset.attribution);
    expect(markup).not.toContain('role="listbox"');
    expect(markup).toContain("min-h-14");
  });

  it("wires the label and listbox ids together", () => {
    const markup = renderToStaticMarkup(<CodingPicker initialOpen initialQuery="fever" />);
    const labelId = markup.match(/<label id="([^"]+)"/)?.[1];
    const inputId = markup.match(/<input[^>]*\sid="([^"]+)"/)?.[1];
    const controls = markup.match(/aria-controls="([^"]+)"/)?.[1];
    const listboxId = markup.match(/<ul[^>]*\sid="([^"]+)"/)?.[1];
    const labelledBy = markup.match(/aria-labelledby="([^"]+)"/)?.[1];
    const activeDescendant = markup.match(/aria-activedescendant="([^"]+)"/)?.[1];
    const optionId = markup.match(/<li[^>]*\sid="([^"]+)"[^>]*role="option"/)?.[1];
    expect(labelId).toBeDefined();
    expect(inputId).toBeDefined();
    expect(labelId).not.toBe(inputId);
    expect(controls).toBe(listboxId);
    expect(labelledBy).toBe(labelId);
    expect(activeDescendant).toBe(optionId);
  });

  it("shows only matching cached options with aria-selected on the active one", () => {
    const markup = renderToStaticMarkup(<CodingPicker initialOpen initialQuery="fever" />);
    expect(markup).toContain('role="listbox"');
    expect(markup).toContain('role="option"');
    expect(markup).toContain("LOCAL-FEVER");
    expect(markup).toContain("Synthetic fixture term: fever");
    expect(markup).toContain('aria-selected="true"');
    expect(markup).not.toContain("LOCAL-COUGH");
    expect(markup).not.toContain('data-testid="coding-selected"');
  });

  it("announces an empty cached-subset result instead of showing stale options", () => {
    const markup = renderToStaticMarkup(<CodingPicker initialOpen initialQuery="zzz-no-match" />);
    expect(markup).toContain('data-testid="coding-empty"');
    expect(markup).toContain("No cached code matches.");
    expect(markup).not.toContain('role="option"');
  });

  it("shows the code system name and required attribution for a cached LOINC subset", () => {
    const attribution =
      "This product includes material from LOINC, copyright Regenstrief Institute, Inc. LOINC is a registered trademark of Regenstrief Institute, Inc. See https://loinc.org/kb/license.";
    const subset = loadCachedSubset({
      format: "sancho-terminology-subset@1",
      fixture: true,
      cleanRoom: true,
      label: "Synthetic LOINC test subset",
      codeSystemId: "loinc",
      source: "test-only",
      licence: "LOINC License",
      attribution,
      redistributionAllowed: true,
      entries: [{ code: "8867-4", display: "Synthetic fixture term: heart rate" }],
    });
    const markup = renderToStaticMarkup(<CodingPicker subset={subset} initialOpen />);
    expect(markup).toContain('data-code-system="loinc"');
    expect(markup).toContain("LOINC:");
    expect(markup).toContain(attribution);
    expect(markup).toContain("8867-4");
  });

  it("supports a custom label, placeholder and disabled state", () => {
    const markup = renderToStaticMarkup(
      <CodingPicker label="Choose coded diagnosis" placeholder="Search cached codes" disabled />,
    );
    expect(markup).toContain("Choose coded diagnosis");
    expect(markup).toContain('placeholder="Search cached codes"');
    expect(markup).toContain("disabled");
  });

  it("renders PHI-free synthetic text", () => {
    const markup = renderToStaticMarkup(<CodingPicker initialOpen initialQuery="fever" />);
    const text = visibleText(markup);
    expect(text).not.toMatch(/patient\s+[A-Z][a-z]+\s+[A-Z][a-z]+/i);
    expect(text).not.toMatch(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    expect(text).not.toMatch(/\b\d{10,}\b/);
    expect(text).toContain("Synthetic fixture term: fever");
  });
});
