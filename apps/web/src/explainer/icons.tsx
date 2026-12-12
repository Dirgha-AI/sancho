import type * as React from "react";

/**
 * Inline template icons for the explainer (R12 PR1).
 *
 * SVG-only allowlist: these hand-defined stroke paths are the entire icon
 * set. No image files, no icon fonts, no generated imagery — in this module
 * or anywhere in the explainer bundle.
 */
export const EXPLAINER_ICON_NAMES = ["check", "upcoming", "watch"] as const;
export type ExplainerIconName = (typeof EXPLAINER_ICON_NAMES)[number];

const ICON_PATHS: Readonly<Record<ExplainerIconName, React.JSX.Element>> = {
  check: <path d="M4 12.5l5 5L20 6.5" />,
  upcoming: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  watch: (
    <>
      <path d="M12 4L21 19.5H3L12 4z" />
      <path d="M12 10v4" />
      <path d="M12 16.8v.2" />
    </>
  ),
};

export function ExplainerIcon({ name, size = 40 }: { readonly name: ExplainerIconName; readonly size?: number }): React.JSX.Element {
  return (
    <svg
      data-explainer-icon={name}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICON_PATHS[name]}
    </svg>
  );
}
