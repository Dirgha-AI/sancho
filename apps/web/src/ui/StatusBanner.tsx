import type { ComponentType } from "react";
import { CheckCircle, Clock, Warning, WifiSlash, type GlyphProps } from "@/ui/glyph";
import type * as React from "react";
import { cn } from "@/ui/utils";

export const BANNER_STATES = ["offline", "pending", "sent", "emergency"] as const;
export type BannerState = (typeof BANNER_STATES)[number];

export interface StatusBannerProps {
  readonly state: BannerState;
  /** Message text in the active language. The banner never adds its own wording. */
  readonly message: string;
}

const ICONS: Readonly<Record<BannerState, ComponentType<GlyphProps>>> = {
  offline: WifiSlash,
  pending: Clock,
  sent: CheckCircle,
  emergency: Warning,
};

const STYLES: Readonly<Record<BannerState, string>> = {
  offline: "border-s-4 border-s-warning bg-warning/10 text-ink",
  pending: "border-s-4 border-s-boundary bg-surface text-ink",
  sent: "border-s-4 border-s-action bg-action/10 text-ink",
  emergency: "border-2 border-danger bg-danger/10 text-danger",
};

/**
 * A status line for the current state. The emergency state uses role="alert" so assistive technology
 * announces it at once. The other states use role="status" and are announced politely.
 */
export function StatusBanner({ state, message }: StatusBannerProps): React.JSX.Element {
  const Icon = ICONS[state];
  return (
    <div
      role={state === "emergency" ? "alert" : "status"}
      data-state={state}
      className={cn(
        "flex items-center gap-3 rounded-xl border px-4 py-3 text-base",
        STYLES[state],
      )}
    >
      <Icon aria-hidden="true" size={24} weight="bold" />
      <span className="min-w-0 wrap-anywhere">{message}</span>
    </div>
  );
}
