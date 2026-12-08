import type { JSX } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { VoiceOrb, VoiceOrbErrorBoundary } from "./VoiceOrb";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubMatchMedia(reducedMotion: boolean): void {
  const matchMedia = vi.fn((query: string) => ({
    matches: query === "(prefers-reduced-motion: reduce)" ? reducedMotion : false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  vi.stubGlobal("window", { matchMedia });
}

function stubWithoutWebgl(): void {
  vi.stubGlobal("document", {
    createElement: vi.fn(() => ({ getContext: vi.fn(() => null) })),
    documentElement: {},
  });
  stubMatchMedia(false);
}

describe("VoiceOrb", () => {
  it("server-renders the default idle orb beside a visible polite status", () => {
    const markup = renderToStaticMarkup(
      <VoiceOrb state="idle" level={0} label="Ready when you are" />,
    );

    expect(markup).toContain('data-state="idle"');
    expect(markup).toContain('data-size="md"');
    expect(markup).toContain('data-orb-ui-theme="radial"');
    expect(markup).toContain('data-orb-ui-state="idle"');
    expect(markup).toContain('aria-label="Ready when you are"');
    expect(markup).toContain('role="status"');
    expect(markup).toContain('aria-live="polite"');
    expect(markup).toContain("Ready when you are");
    expect(markup).not.toContain("<button");
    expect(markup).toContain('data-voice-orb-renderer="orb"');
  });

  it("paints the Sancho palette instead of orb-ui's navy/cobalt defaults", () => {
    const markup = renderToStaticMarkup(
      <VoiceOrb state="idle" level={0} label="Ready when you are" />,
    );

    // orb-ui radial defaults: deep, cobalt, aqua, pale, membrane, seam.
    for (const orbDefault of ["#011b5e", "#0457c2", "#3dc2c9", "#c4f5f2", "#78d6d6"]) {
      expect(markup).not.toContain(orbDefault);
    }
    // Sancho action green reaches the theme's cobalt slot.
    expect(markup).toContain("#0f6b40");
    // The canvas owns its pixels; a text utility on Orb would be a no-op.
    expect(markup).not.toContain("text-action");
  });

  it.each([
    { level: -0.5, expected: 0 },
    { level: 0.42, expected: 0.42 },
    { level: 1.5, expected: 1 },
  ])("clamps listening level $level to $expected", ({ level, expected }) => {
    const markup = renderToStaticMarkup(
      <VoiceOrb state="listening" level={level} label="Listening" />,
    );

    expect(markup).toContain('data-state="listening"');
    expect(markup).toContain(`data-level="${expected}"`);
    expect(markup).toContain('data-orb-ui-state="listening"');
  });

  it.each([
    { level: -1, expected: 0 },
    { level: 0.37, expected: 0.37 },
    { level: 9, expected: 1 },
  ])("clamps speaking level $level to $expected", ({ level, expected }) => {
    const markup = renderToStaticMarkup(
      <VoiceOrb state="speaking" level={level} label="Speaking" />,
    );

    expect(markup).toContain('data-state="speaking"');
    expect(markup).toContain(`data-level="${expected}"`);
    expect(markup).toContain('data-orb-ui-state="speaking"');
  });

  it("renders the supplied error text and error state", () => {
    const label = "Microphone permission is off";
    const markup = renderToStaticMarkup(
      <VoiceOrb state="error" level={0} label={label} />,
    );

    expect(markup).toContain('data-state="error"');
    expect(markup).toContain('data-orb-ui-state="error"');
    expect(markup).toContain(label);
    expect(markup).toContain("text-danger");
    expect(markup).toContain("outline-danger/70");
  });

  it.each(["listening", "speaking"] as const)(
    "never serializes a non-finite %s level",
    (state) => {
      for (const level of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const markup = renderToStaticMarkup(
          <VoiceOrb state={state} level={level} label="Level" />,
        );

        expect(markup).toContain('data-level="0"');
        expect(markup).not.toMatch(/NaN|Infinity/);
      }
    },
  );

  it("keeps one renderer and one theme across level changes", () => {
    const low = renderToStaticMarkup(
      <VoiceOrb state="listening" level={0.1} label="Level 10%" />,
    );
    const high = renderToStaticMarkup(
      <VoiceOrb state="listening" level={0.95} label="Level 95%" />,
    );

    expect(low).toContain('data-voice-orb-renderer="orb"');
    expect(high).toContain('data-voice-orb-renderer="orb"');
    expect(low).not.toContain("data-voice-orb-fallback");
    expect(high).not.toContain("data-voice-orb-fallback");

    // A stable theme string is what stops orb-ui recreating its WebGL context on
    // every volume update; the serialized gradient stands in for that identity.
    const gradient = (markup: string) => markup.match(/conic-gradient\([^)]+\)/)?.[0];
    expect(gradient(low)).toBeDefined();
    expect(gradient(low)).toBe(gradient(high));
  });

  it("renders deterministically for identical props", () => {
    const render = () =>
      renderToStaticMarkup(
        <VoiceOrb state="speaking" level={0.5} label="Speaking" size="lg" />,
      );

    expect(render()).toBe(render());
  });

  it.each([
    { state: "idle" as const, label: "Ready when you are", shape: "ring" },
    { state: "listening" as const, label: "Listening at 40 percent", shape: "bars" },
    { state: "speaking" as const, label: "Speaking back to you", shape: "wave" },
    { state: "error" as const, label: "Microphone permission is off", shape: "alert" },
  ])(
    "reduced motion renders a $shape indicator and distinct label for $state",
    ({ state, label, shape }) => {
      stubMatchMedia(true);

      const markup = renderToStaticMarkup(
        <VoiceOrb state={state} level={0.4} label={label} size="sm" />,
      );

      expect(markup).toContain('data-voice-orb-fallback="true"');
      expect(markup).toContain('data-voice-orb-fallback-reason="reduced-motion"');
      expect(markup).toContain('data-voice-orb-renderer="static"');
      expect(markup).toContain(`data-voice-orb-shape="${shape}"`);
      expect(markup).toContain(`data-voice-orb-glyph="${state}"`);
      expect(markup).toContain(label);
      expect(markup).toContain("size-24");
      expect(markup).not.toContain("<canvas");
    },
  );

  it("gives every reduced-motion state a different shape", () => {
    stubMatchMedia(true);

    const shapes = (["idle", "listening", "speaking", "error"] as const).map((state) => {
      const markup = renderToStaticMarkup(
        <VoiceOrb state={state} level={0} label={state} />,
      );
      return markup.match(/data-voice-orb-shape="([^"]+)"/)?.[1];
    });

    expect(new Set(shapes).size).toBe(4);
  });

  it("does not mount a WebGL canvas when the browser has no context", () => {
    stubWithoutWebgl();

    const markup = renderToStaticMarkup(
      <VoiceOrb state="listening" level={0.3} label="Listening at 30 percent" />,
    );

    expect(markup).toContain('data-voice-orb-fallback="true"');
    expect(markup).toContain('data-voice-orb-fallback-reason="webgl-unavailable"');
    expect(markup).toContain('data-voice-orb-renderer="static"');
    expect(markup).toContain('data-voice-orb-shape="bars"');
    expect(markup).toContain("Listening at 30 percent");
    expect(markup).not.toContain("<canvas");
    expect(markup).not.toContain("data-orb-ui-theme");
  });

  it("renders the static fallback once the boundary catches a render failure", () => {
    const boundary = new VoiceOrbErrorBoundary({
      children: <span>canvas child</span>,
      fallback: <span data-voice-orb-fallback="true">static child</span>,
    });

    expect(renderToStaticMarkup(boundary.render() as JSX.Element)).toContain("canvas child");

    Object.assign(boundary.state, VoiceOrbErrorBoundary.getDerivedStateFromError());

    const failed = renderToStaticMarkup(boundary.render() as JSX.Element);
    expect(failed).toContain('data-voice-orb-fallback="true"');
    expect(failed).toContain("static child");
    expect(failed).not.toContain("canvas child");
  });
});
