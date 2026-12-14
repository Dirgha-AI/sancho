import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { useStrings } from "./useStrings";

function Probe() {
  const { text, resolve } = useStrings();
  const intro = resolve("consent.intro");
  return (
    <div>
      {text("consent.intro")}|{text("no.such.key")}|{text("intake.questionOf", { current: 2, total: 5 })}|
      {intro.draft ? "draft" : "reviewed"}|{intro.notReviewed ? "notice" : "ok"}
    </div>
  );
}

describe("useStrings", () => {
  it("shows English draft text (labelled draft, with notice) instead of the raw key", () => {
    const markup = renderToStaticMarkup(<Probe />);
    expect(markup).toContain("We will ask for your permission before the microphone is used.");
    expect(markup).not.toContain("consent.intro");
    expect(markup).toContain("draft|notice");
  });

  it("never falls back to the raw key for a missing key", () => {
    const markup = renderToStaticMarkup(<Probe />);
    expect(markup).not.toContain("no.such.key");
  });

  it("formats placeholders through text()", () => {
    const markup = renderToStaticMarkup(<Probe />);
    expect(markup).toContain("Question 2 of 5");
  });
});
