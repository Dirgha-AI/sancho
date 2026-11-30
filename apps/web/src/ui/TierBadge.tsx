import type { CapabilityTier } from "@sancho/core";
import type * as React from "react";
import { Badge } from "@/ui/badge";

export interface TierBadgeProps {
  readonly tier: CapabilityTier;
  /** Text from the catalog key `tier.<tier>`. This component never chooses the wording. */
  readonly label: string;
}

/** Shows a language's real capability tier. The tier is also in `data-tier` for tests and the gallery. */
export function TierBadge({ tier, label }: TierBadgeProps): React.JSX.Element {
  return (
    <Badge variant="outline" data-tier={tier} className="h-auto min-h-7 px-3 py-1 text-sm whitespace-normal wrap-anywhere">
      {label}
    </Badge>
  );
}
