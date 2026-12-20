import { existsSync, readFileSync, readdirSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { App } from "./App";
import { matchRoute, ROUTES } from "./ui/routes";

describe("App", () => {
  it("renders the patient dashboard inside main", () => {
    const markup = renderToStaticMarkup(<App />);
    expect(markup).toContain('data-testid="patient-dashboard"');
    expect(markup).toContain("Start health intake");
    expect(markup).toContain('href="/voice-notes"');
    expect(markup).toContain("View reminders");
    expect(markup).toContain("Your privacy and choices");
  });

  it("offers one link per destination on the dashboard", () => {
    const markup = renderToStaticMarkup(<App />);
    const start = markup.indexOf('data-testid="patient-dashboard"');
    const end = markup.indexOf("</main>", start);
    const dashboard = markup.slice(start, end === -1 ? undefined : end);
    const hrefs = [...dashboard.matchAll(/href="(\/[^"]*)"/g)].map((match) => match[1]);
    const duplicated = hrefs.filter((href, index) => hrefs.indexOf(href) !== index);
    expect(duplicated).toEqual([]);
  });

  it("keeps the dashboard primary tasks as links to intake and voice notes", () => {
    const markup = renderToStaticMarkup(<App />);
    const start = markup.indexOf('data-testid="patient-dashboard"');
    const end = markup.indexOf("</main>", start);
    const dashboard = markup.slice(start, end === -1 ? undefined : end);
    expect(dashboard).toContain("Consult Sancho");
    expect(dashboard).toContain('href="/intake"');
    expect(dashboard).toContain("Open voice notes");
    expect(dashboard).toContain('href="/voice-notes"');
    expect(dashboard).not.toContain("min-h-12");
  });

  it("renders the primary navigation as real links", () => {
    const markup = renderToStaticMarkup(<App />);
    for (const href of ["/", "/intake", "/chat", "/cases", "/reminders", "/settings"]) {
      expect(markup).toContain(`href="${href}"`);
    }
  });

  it("resolves every rendered shell link to a declared route", () => {
    const markup = renderToStaticMarkup(<App />);
    const linked = [...markup.matchAll(/href="(\/[^"]*)"/g)]
      .map((match) => match[1])
      .filter((href): href is string => href !== undefined);
    expect(linked.length).toBeGreaterThan(0);
    expect(linked.filter((href) => matchRoute(href) === null)).toEqual([]);
  });

  it("answers an unknown URL with the not-found screen instead of a blank page", () => {
    const markup = renderAt("/does-not-exist");
    expect(markup).toContain("Page not found");
    expect(markup).toContain('href="/consult"');
  });
});

const PAGE_MARKERS: Readonly<Record<string, RegExp>> = {
  "/": /Your care, in your words/,
  "/intake": /Loading Sancho Consult/,
  "/chat": /Loading Sancho Consult/,
  "/consult": /Loading consult/,
  "/cases": /Loading saved cases/,
  "/clinician": /Loading clinician inbox/,
  "/reminders": /Loading reminders/,
  "/voice-notes": /Loading voice notes/,
  "/settings": /Loading settings/,
  "/device": /Loading shared phone/,
  "/consent": /Loading permissions/,
  "/privacy": /Loading privacy notice/,
  "/emergency": /Emergency help/,
  "/voice": /Loading Sancho Consult/,
  "/receipt": /Loading receipt/,
  "/research": /Loading research plan/,
  "/demo-v5": /Loading demo walkthrough/,
  "/checkin": /Loading warm check-in/,
  "/explainer": /Loading your report explained/,
  // Lazy dual-surface pages: static render shows the Suspense fallback (denied screens are
  // covered directly by surfaces.test.tsx via the page components).
  "/regulator": /Loading regulator/,
  "/developer": /Loading developer/,
  "/showcase": /Loading showcase/,
  "/family": /Loading family/,
  "/share": /Loading share/,
  "/contribute": /Loading contribute/,
};

describe("routes and links", () => {
  it("has a page module for every declared route", () => {
    const missing = ROUTES
      .filter((route) => !existsSync(new URL(`./pages/${route.page}.tsx`, import.meta.url)))
      .map((route) => route.path);
    expect(missing).toEqual([]);
  });

  it("renders the consent screen at /consent instead of the not-found screen", () => {
    const markup = renderAt("/consent");
    expect(markup).toContain("Loading permissions");
    expect(markup).not.toContain("Page not found");
  });

  it("renders the patient dashboard at /app instead of the not-found screen", () => {
    const markup = renderAt("/app");
    expect(markup).toContain('data-testid="patient-dashboard"');
    expect(markup).not.toContain("Page not found");
  });

  it("renders a page, not the not-found screen, at every declared route", () => {
    const broken = ROUTES.filter((route) => {
      const markup = renderAt(route.path);
      const marker = PAGE_MARKERS[route.path];
      return markup.includes("Page not found") || marker === undefined || !marker.test(markup);
    }).map((route) => route.path);
    expect(broken).toEqual([]);
  });

  it("names only declared routes when the source builds a link", () => {
    const declared = new Set<string>(ROUTES.map((route) => route.name));
    const undeclared = inAppRouteNames().filter((name) => !declared.has(name));
    expect(inAppRouteNames().length).toBeGreaterThan(5);
    expect(undeclared).toEqual([]);
  });
});

function sourceFiles(dir: URL): URL[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isDirectory()) return sourceFiles(new URL(`${entry.name}/`, dir));
    return entry.name.endsWith(".tsx") && !entry.name.includes(".test.") ? [new URL(entry.name, dir)] : [];
  });
}

/** Every route name the app source passes to `routePath(...)`, once each. */
function inAppRouteNames(): string[] {
  const names = sourceFiles(new URL("./", import.meta.url)).flatMap((file) =>
    [...readFileSync(file, "utf8").matchAll(/routePath\("([^"]+)"\)/g)].map((match) => match[1] ?? ""),
  );
  return [...new Set(names)].filter((name) => name !== "");
}

function renderAt(pathname: string): string {
  const global = globalThis as { window?: unknown };
  const previous = global.window;
  global.window = {
    location: { pathname, search: "" },
    history: { pushState() {} },
    scrollTo() {},
    addEventListener() {},
    removeEventListener() {},
  };
  try {
    return renderToStaticMarkup(<App />);
  } finally {
    if (previous === undefined) {
      delete global.window;
    } else {
      global.window = previous;
    }
  }
}

describe("index.html", () => {
  it("declares English and left-to-right direction", () => {
    const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
    expect(html).toContain('<html lang="en" dir="ltr">');
  });
});
