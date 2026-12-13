import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AcousticWave } from "./AcousticWave";

describe("AcousticWave", () => {
  it("renders a decorative bar strip for the active state", () => {
    const html = renderToStaticMarkup(<AcousticWave state="speaking" />);
    expect(html).toContain("data-acoustic-wave");
    expect(html).toContain('data-state="speaking"');
    expect(html).toContain('aria-hidden="true"');
    expect(html.match(/data-acoustic-bar/g)).toHaveLength(15);
  });

  it("uses the CSS-paced oscillation when no level signal exists (SR tier / TTS)", () => {
    const html = renderToStaticMarkup(<AcousticWave state="listening" level={null} />);
    expect(html).toContain("acoustic-bar");
    expect(html).toContain("animation-delay");
  });

  it("sizes bars from the real recorder level when one is supplied", () => {
    const quiet = renderToStaticMarkup(<AcousticWave state="listening" level={0} />);
    const loud = renderToStaticMarkup(<AcousticWave state="listening" level={1} />);
    expect(quiet).not.toContain("bg-primary acoustic-bar");
    expect(quiet).toContain("height:4px");
    expect(loud).toContain("height:30px");
  });

  it("dims while processing", () => {
    const html = renderToStaticMarkup(<AcousticWave state="processing" />);
    expect(html).toContain('data-state="processing"');
    expect(html).toContain("bg-primary/60");
  });
});
