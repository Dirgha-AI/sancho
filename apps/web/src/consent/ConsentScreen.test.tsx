import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ConsentScreen } from "./ConsentScreen";

describe("ConsentScreen intro text (X22)", () => {
  it("English render shows the intro text and the still-being-checked notice, never an empty paragraph", () => {
    const markup = renderToStaticMarkup(<ConsentScreen language="en" onDone={() => undefined} />);
    expect(markup).toContain("We will ask for your permission before the microphone is used.");
    expect(markup).toContain("This text is still being checked.");
    expect(markup).not.toContain("<p></p>");
    expect(markup).not.toContain("consent.intro");
  });

  it("Hindi render shows the English intro fallback with the Hindi notice, never an empty paragraph", () => {
    const markup = renderToStaticMarkup(<ConsentScreen language="hi" onDone={() => undefined} />);
    expect(markup).toContain("We will ask for your permission before the microphone is used.");
    expect(markup).toContain("यह पाठ अभी जाँचा जा रहा है।");
    expect(markup).not.toContain("<p></p>");
    expect(markup).not.toContain("consent.intro");
  });
});
