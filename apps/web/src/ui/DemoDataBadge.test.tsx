import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DemoDataBadge, isWebDemoModeValue } from "./DemoDataBadge";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("isWebDemoModeValue (build flag convention)", () => {
  it("treats unset/true as demo and only the exact string false as live", () => {
    expect(isWebDemoModeValue(undefined)).toBe(true);
    expect(isWebDemoModeValue("true")).toBe(true);
    expect(isWebDemoModeValue("false")).toBe(false);
  });
});

describe("DemoDataBadge (R1)", () => {
  it("shows a visible Demo data badge when the build/demo flag is on", () => {
    vi.stubEnv("VITE_DEMO_MODE", "true");
    const markup = renderToStaticMarkup(<DemoDataBadge />);
    expect(markup).toContain('data-testid="demo-data-badge"');
    expect(markup).toContain("Demo data");
    expect(markup).toContain("synthetic, not real patient data");
  });

  it("shows the badge for the unset-flag demo default", () => {
    vi.stubEnv("VITE_DEMO_MODE", "");
    const markup = renderToStaticMarkup(<DemoDataBadge />);
    expect(markup).toContain('data-testid="demo-data-badge"');
    expect(markup).toContain("Demo data");
  });

  it("renders nothing in live mode (VITE_DEMO_MODE=false)", () => {
    vi.stubEnv("VITE_DEMO_MODE", "false");
    const markup = renderToStaticMarkup(<DemoDataBadge />);
    expect(markup).toBe("");
    expect(markup).not.toContain("Demo data");
  });

  it("honours an explicit demoMode override over the build flag", () => {
    expect(renderToStaticMarkup(<DemoDataBadge demoMode={true} />)).toContain("Demo data");
    expect(renderToStaticMarkup(<DemoDataBadge demoMode={false} />)).toBe("");
  });

  it("renders Hindi wording when isHindi", () => {
    const markup = renderToStaticMarkup(<DemoDataBadge demoMode={true} isHindi />);
    expect(markup).toContain("डेमो डेटा");
    expect(markup).not.toContain("Demo data");
  });
});
