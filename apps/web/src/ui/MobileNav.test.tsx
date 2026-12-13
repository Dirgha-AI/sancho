import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isNavActive, MENU_SECTIONS, MOBILE_PRIMARY, MobileNav } from "./MobileNav";
import { canonicalPath, matchRoute, ROUTES, routePath } from "./routes";

function anchorFor(markup: string, href: string): string {
  const match = markup.match(new RegExp(`<a[^>]*href="${href.replaceAll("/", "\\/")}"[^>]*>`));
  return match?.[0] ?? "";
}

describe("MobileNav primary bar", () => {
  it("renders Home, Chat and Cases as real links with a Menu button", () => {
    const markup = renderToStaticMarkup(<MobileNav pathname="/" />);
    for (const item of MOBILE_PRIMARY) {
      expect(markup).toContain(`href="${routePath(item.name)}"`);
    }
    expect(markup).toContain(">Menu<");
    expect(markup).not.toContain('id="mobile-menu-sheet"');
  });

  it("marks only the current destination with aria-current", () => {
    const markup = renderToStaticMarkup(<MobileNav pathname="/cases" />);
    expect(anchorFor(markup, "/cases")).toContain('aria-current="page"');
    expect(anchorFor(markup, "/")).not.toContain("aria-current");
    expect(anchorFor(markup, "/chat")).not.toContain("aria-current");
  });

  it("marks Home current on the root path", () => {
    const markup = renderToStaticMarkup(<MobileNav pathname="/" />);
    expect(anchorFor(markup, "/")).toContain('aria-current="page"');
  });

  it("gives every bar destination a 56px minimum target and a focus ring", () => {
    const markup = renderToStaticMarkup(<MobileNav pathname="/" />);
    const anchors = markup.match(/<a[^>]*>/g) ?? [];
    expect(anchors.length).toBe(MOBILE_PRIMARY.length);
    for (const anchor of anchors) {
      expect(anchor).toContain("min-h-14");
      expect(anchor).toContain("focus-visible:ring-2");
    }
    expect(markup).toContain("pb-[env(safe-area-inset-bottom)]");
    expect(markup).toContain("gap-2");
    expect(markup).toContain("md:hidden");
  });

  it("exposes the Menu button state to assistive tech", () => {
    const markup = renderToStaticMarkup(<MobileNav pathname="/" />);
    expect(markup).toContain('aria-haspopup="dialog"');
    expect(markup).toContain('aria-expanded="false"');
    expect(markup).toContain('aria-controls="mobile-menu-sheet"');
  });

  it("renders Hindi labels when Hindi is active", () => {
    const markup = renderToStaticMarkup(<MobileNav pathname="/" isHindi />);
    expect(markup).toContain("होम");
    expect(markup).toContain("मेनू");
  });
});

describe("MobileNav menu sheet", () => {
  const markup = renderToStaticMarkup(<MobileNav pathname="/family" open />);

  it("renders a modal dialog labelled by its heading", () => {
    expect(markup).toContain('aria-expanded="true"');
    expect(markup).toContain('id="mobile-menu-sheet"');
    expect(markup).toContain('role="dialog"');
    expect(markup).toContain('aria-modal="true"');
    expect(markup).toContain('aria-labelledby="mobile-menu-title"');
    expect(markup).toContain('id="mobile-menu-title"');
  });

  it("has a 48px close button and a 48px backdrop dismiss control", () => {
    const buttons = markup.match(/<button[^>]*>/g) ?? [];
    expect(buttons.some((button) => button.includes("min-h-12") && button.includes("min-w-12"))).toBe(true);
    expect(markup).toContain('aria-label="Close menu"');
  });

  it("lists every major surface grouped in sections", () => {
    for (const section of MENU_SECTIONS) {
      expect(markup).toContain(section.titleEn);
      for (const item of section.items) {
        expect(markup).toContain(`href="${routePath(item.name)}"`);
      }
    }
    for (const label of ["Chat", "Clinician inbox", "Family", "Developer", "Settings", "Consent"]) {
      expect(markup).toContain(label);
    }
  });

  it("marks the current route inside the sheet", () => {
    const sheet = markup.slice(markup.indexOf('id="mobile-menu-sheet"'));
    expect(anchorFor(sheet, "/family")).toContain('aria-current="page"');
  });

  it("gives every sheet row a 48px minimum target and a focus ring", () => {
    const sheet = markup.slice(markup.indexOf('id="mobile-menu-sheet"'));
    const anchors = sheet.match(/<a[^>]*>/g) ?? [];
    expect(anchors.length).toBe(MENU_SECTIONS.reduce((count, section) => count + section.items.length, 0));
    for (const anchor of anchors) {
      expect(anchor).toContain("min-h-12");
      expect(anchor).toContain("focus-visible:ring-2");
    }
  });
});

describe("MobileNav destinations resolve to registered routes", () => {
  const declaredPaths = new Set(ROUTES.map((route) => route.path));
  const declaredNames = new Set(ROUTES.map((route) => route.name));

  it("docks only registered routes in the primary bar", () => {
    expect(MOBILE_PRIMARY.map((item) => item.name)).toEqual(["home", "chat", "cases"]);
    for (const item of MOBILE_PRIMARY) {
      expect(declaredNames.has(item.name)).toBe(true);
      expect(declaredPaths.has(routePath(item.name))).toBe(true);
      expect(matchRoute(routePath(item.name))).not.toBeNull();
    }
  });

  it("lists each sheet destination once, and only registered routes", () => {
    const names = MENU_SECTIONS.flatMap((section) => section.items.map((item) => item.name));
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) {
      expect(declaredNames.has(name), name).toBe(true);
      expect(matchRoute(routePath(name)), name).not.toBeNull();
    }
  });

  it("covers the surfaces a lost user asks for, where routes exist", () => {
    const names = MENU_SECTIONS.flatMap((section) => section.items.map((item) => item.name));
    const unique = new Set(names);
    for (const name of ["home", "chat", "cases", "clinician", "family", "developer", "settings", "consent"] as const) {
      expect(unique.has(name), name).toBe(true);
    }
    // Brutal focus (main 6d14f0f): /intake and /voice alias to the live chat,
    // so Chat is listed exactly once and neither alias gets a nav entry.
    expect(names.filter((name) => name === "chat")).toHaveLength(1);
    expect(unique.has("intake")).toBe(false);
    expect(unique.has("voice")).toBe(false);
    expect(MOBILE_PRIMARY.map((item) => item.name)).not.toContain("intake");
    expect(MOBILE_PRIMARY.map((item) => item.name)).not.toContain("voice");
    // No offline-demo entry points in the bar or the sheet.
    const rendered = renderToStaticMarkup(<MobileNav pathname="/" open />);
    expect(rendered).not.toMatch(/offline demo/i);
    // No such routes exist in the registry, so no sheet link may claim them.
    expect(declaredNames.has("lab" as never)).toBe(false);
    expect(declaredNames.has("commons" as never)).toBe(false);
    expect(declaredNames.has("academy" as never)).toBe(false);
  });
});

describe("/app alias", () => {
  it("canonicalises /app to the home route instead of the not-found screen", () => {
    expect(canonicalPath("/app")).toBe("/");
    expect(matchRoute("/app")?.name).toBe("home");
    expect(isNavActive("/app", "/")).toBe(false);
    expect(isNavActive(canonicalPath("/app"), "/")).toBe(true);
  });
});

describe("isNavActive", () => {
  it("matches a route and its sub-paths, with root special-cased", () => {
    expect(isNavActive("/", "/")).toBe(true);
    expect(isNavActive("", "/")).toBe(true);
    expect(isNavActive("/cases", "/")).toBe(false);
    expect(isNavActive("/cases", "/cases")).toBe(true);
    expect(isNavActive("/clinician/cases/1", "/cases")).toBe(false);
    expect(isNavActive("/voice-notes/new", "/voice-notes")).toBe(true);
    expect(isNavActive("/chatty", "/chat")).toBe(false);
  });
});
