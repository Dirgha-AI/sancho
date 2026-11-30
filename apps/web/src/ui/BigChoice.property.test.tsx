import fc from "fast-check";
import type { ReactElement } from "react";
import { describe, it } from "vitest";
import { BigChoice, CHOICE_VALUES, type ChoiceValue } from "./BigChoice";

interface ChoiceProps {
  readonly "data-value": ChoiceValue;
  readonly onClick: () => void;
}

// Property 5: for any choice pressed, onChoose receives one of CHOICE_VALUES, whatever labels are passed in.
// Validates Requirement 2.2. The component is a plain function with no hooks, so it is called directly.
describe("Property 5: BigChoice reports fixed values", () => {
  it("passes one of CHOICE_VALUES for any labels and any button pressed", () => {
    const labelArb = fc.record({
      yes: fc.string(),
      no: fc.string(),
      unsure: fc.string(),
      repeat: fc.string(),
      stop: fc.string(),
    });

    fc.assert(
      fc.property(labelArb, fc.constantFrom(...CHOICE_VALUES), (labels, pick) => {
        const received: ChoiceValue[] = [];
        const tree = BigChoice({ labels, onChoose: (value) => received.push(value) }) as ReactElement<{
          children: ReactElement<ChoiceProps>[];
        }>;
        const button = tree.props.children.find((child) => child.props["data-value"] === pick);
        if (button === undefined) {
          throw new Error(`no button for ${pick}`);
        }
        button.props.onClick();
        return received.length === 1 && CHOICE_VALUES.includes(received[0]!);
      }),
    );
  });
});
