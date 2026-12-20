import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { House } from "@phosphor-icons/react";
import { App } from "../App";
import { BigChoice } from "../ui/BigChoice";
import { MobileNav } from "../ui/MobileNav";
import { PageHeader } from "../ui/PageHeader";
import { StatusBanner } from "../ui/StatusBanner";
import { auditMarkup, parseMarkup } from "./contract";

const labels = { yes: "Yes", no: "No", unsure: "Not sure", repeat: "Repeat", stop: "Stop" };

const screens: [string, string][] = [
  ["home dashboard", renderToStaticMarkup(<App />)],
  ["mobile navigation", renderToStaticMarkup(<MobileNav pathname="/cases" />)],
  ["emergency banner", renderToStaticMarkup(<StatusBanner state="emergency" message="Call 112 now." />)],
  ["offline banner", renderToStaticMarkup(<StatusBanner state="offline" message="Saved on this device." />)],
  ["intake choices", renderToStaticMarkup(<BigChoice labels={labels} onChoose={() => undefined} />)],
  [
    "page header",
    renderToStaticMarkup(
      <PageHeader title="Saved cases" description="Cases stored on this device." back="/" icon={<House aria-hidden="true" />} />,
    ),
  ],
];

describe("assistive-technology markup contract", () => {
  for (const [name, markup] of screens) {
    it(`${name} has no contract violations`, () => {
      expect(markup).not.toBe("");
      const issues = auditMarkup(parseMarkup(markup));
      expect(issues, JSON.stringify(issues)).toEqual([]);
    });
  }
});

describe("the auditor catches planted defects", () => {
  const rules = (markup: string) => auditMarkup(parseMarkup(markup)).map((issue) => issue.rule);

  it("unnamed controls", () => {
    expect(rules("<button></button><input /><a href=\"/x\"></a>")).toContain("control-name");
  });

  it("missing image alternatives", () => {
    expect(rules("<img src=\"x.png\" />")).toContain("img-alt");
  });

  it("empty live regions", () => {
    expect(rules("<div role=\"status\"></div>")).toContain("live-empty");
  });

  it("positive tabindex", () => {
    expect(rules("<div tabindex=\"2\">x</div>")).toContain("tabindex");
  });

  it("focusable content hidden from assistive technology", () => {
    expect(rules("<div aria-hidden=\"true\"><button>Go</button></div>")).toContain("hidden-focusable");
  });

  it("skipped heading levels", () => {
    expect(rules("<h1>One</h1><h4>Four</h4>")).toContain("heading-order");
  });

  it("duplicate ids and dangling references", () => {
    expect(rules("<p id=\"x\">a</p><p id=\"x\">b</p><div aria-labelledby=\"gone\"></div>")).toEqual(
      expect.arrayContaining(["duplicate-id", "aria-labelledby"]),
    );
  });

  it("unnamed dialogs", () => {
    expect(rules("<div role=\"dialog\">x</div>")).toContain("dialog-name");
  });
});
