import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import verify from "./demoVerify.json";
import { ShowcasePage } from "./ShowcasePage";

describe("ShowcasePage", () => {
  const html = renderToStaticMarkup(<ShowcasePage />);

  it("is an open showcase with no login gate", () => {
    expect(html).toContain("Open showcase - no login");
    expect(html).not.toContain("Access denied");
  });

  it("renders the recorded verifier counts from the static report", () => {
    expect(html).toContain(`kept ${verify.kept} - corrected ${verify.corrected} - dropped ${verify.dropped}`);
  });

  it("labels the data synthetic and offers no checkout", () => {
    expect(html.toLowerCase()).toContain("demo data, not live");
    expect(html).not.toContain("Add to cart");
    expect(html).toContain("Contact");
  });
});
