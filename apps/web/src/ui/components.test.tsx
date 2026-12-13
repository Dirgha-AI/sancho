import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BigChoice, CHOICE_VALUES, type ChoiceValue } from "./BigChoice";
import { StatusBanner, type BannerState } from "./StatusBanner";
import { TierBadge } from "./TierBadge";

const labels: Record<ChoiceValue, string> = {
  yes: "Yes",
  no: "No",
  unsure: "Not sure",
  repeat: "Repeat",
  stop: "Stop",
};

/** Splits the markup into one string per button, in document order. */
function buttons(markup: string): string[] {
  return markup.match(/<button[\s\S]*?<\/button>/g) ?? [];
}

describe("BigChoice", () => {
  const markup = renderToStaticMarkup(<BigChoice labels={labels} onChoose={() => undefined} />);

  it("renders the five choices in CHOICE_VALUES order", () => {
    const values = buttons(markup).map((button) => button.match(/data-value="([^"]+)"/)?.[1]);
    expect(values).toEqual([...CHOICE_VALUES]);
  });

  it("gives every control type=button and a 56 px minimum size", () => {
    for (const button of buttons(markup)) {
      expect(button).toContain('type="button"');
      expect(button).toContain("min-h-14");
      expect(button).toContain("min-w-14");
    }
  });

  it("makes Yes/No extra prominent (but not destructive) for red-flag questions", () => {
    const flagged = renderToStaticMarkup(<BigChoice labels={labels} onChoose={() => undefined} prominentYesNo />);
    const flaggedButtons = buttons(flagged);
    const yes = flaggedButtons.find((button) => button.includes('data-value="yes"'))!;
    const no = flaggedButtons.find((button) => button.includes('data-value="no"'))!;
    const unsure = flaggedButtons.find((button) => button.includes('data-value="unsure"'))!;
    for (const button of [yes, no]) {
      expect(button).toContain("min-h-20");
      expect(button).toContain("text-2xl");
      expect(button).not.toContain("bg-destructive");
      expect(button).not.toContain("text-destructive");
      expect(button).not.toContain("autofocus");
    }
    expect(unsure).toContain("min-h-14");
    expect(unsure).not.toContain("min-h-20");
  });

  it("gives every control a text name in the active language", () => {
    const names = buttons(markup).map((button) => button.replace(/<[^>]+>/g, "").trim());
    expect(names).toEqual(["Yes", "No", "Not sure", "Repeat", "Stop"]);
  });
});

describe("StatusBanner", () => {
  it("uses role=alert for the emergency state only", () => {
    const states: BannerState[] = ["offline", "pending", "sent", "emergency"];
    for (const state of states) {
      const markup = renderToStaticMarkup(<StatusBanner state={state} message="Message" />);
      const expected = state === "emergency" ? "alert" : "status";
      expect(markup).toContain(`role="${expected}"`);
      expect(markup).toContain(`data-state="${state}"`);
    }
  });

  it("shows the message text it is given", () => {
    const markup = renderToStaticMarkup(<StatusBanner state="sent" message="Saved on this device" />);
    expect(markup).toContain("Saved on this device");
  });
});

describe("TierBadge", () => {
  it("shows the given label and the real tier", () => {
    const markup = renderToStaticMarkup(<TierBadge tier="record_only" label="Record only" />);
    expect(markup).toContain('data-tier="record_only"');
    expect(markup).toContain("Record only");
  });
});
