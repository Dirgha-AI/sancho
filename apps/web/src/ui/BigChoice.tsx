import type * as React from "react";
import { Button } from "@/ui/button";
import { cn } from "@/ui/utils";

/** The five answers a patient can give. Values are fixed; only the labels are translated (design decision D3). */
export const CHOICE_VALUES = ["yes", "no", "unsure", "repeat", "stop"] as const;
export type ChoiceValue = (typeof CHOICE_VALUES)[number];

export interface BigChoiceProps {
  /** Visible and accessible text for each choice, in the active language. */
  readonly labels: Readonly<Record<ChoiceValue, string>>;
  /** Receives one of CHOICE_VALUES, never a label. */
  readonly onChoose: (value: ChoiceValue) => void;
  readonly disabled?: boolean;
  readonly className?: string;
}

/** Five large, labelled answer buttons in fixed order. Each button is at least 56 by 56 CSS pixels. */
export function BigChoice({ labels, onChoose, disabled = false, className }: BigChoiceProps): React.JSX.Element {
  return (
    <div role="group" className={cn("grid grid-cols-1 gap-3", className)}>
      {CHOICE_VALUES.map((value) => (
        <Button
          key={value}
          type="button"
          variant="outline"
          size="lg"
          data-value={value}
          disabled={disabled}
          className="min-h-14 min-w-14 w-full justify-center h-auto whitespace-normal wrap-anywhere text-center text-lg"
          onClick={() => onChoose(value)}
        >
          {labels[value]}
        </Button>
      ))}
    </div>
  );
}
