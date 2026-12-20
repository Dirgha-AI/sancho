import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCatalog } from "./catalog";

type CatalogsModule = typeof import("./catalogs");

/** A fresh catalogs module, so the eager set is observable despite the test setup preloading. */
async function freshCatalogs(): Promise<CatalogsModule> {
  vi.resetModules();
  return import("./catalogs");
}

describe("lazy locale catalogs", () => {
  afterEach(() => {
    vi.resetModules();
  });

  it("loads only the fallback locales eagerly", async () => {
    const { CATALOGS, EAGER_CATALOG_TAGS } = await freshCatalogs();
    expect([...CATALOGS.keys()].sort()).toEqual([...EAGER_CATALOG_TAGS].sort());
    expect(CATALOGS.has("en")).toBe(true);
    expect(CATALOGS.has("hi")).toBe(true);
    expect(CATALOGS.has("ta")).toBe(false);
  });

  it("loads a locale on demand once and caches it", async () => {
    const { CATALOGS, isCatalogLoaded, loadCatalog } = await freshCatalogs();
    const [first, second] = await Promise.all([loadCatalog("ta"), loadCatalog("ta")]);
    expect(first).toBe(second);
    expect(CATALOGS.get("ta")).toBe(first);
    expect(isCatalogLoaded("ta")).toBe(true);
    expect(first["choice.yes"]).toBeDefined();
  });

  it("maps regional tags to their base catalog", async () => {
    const { isCatalogLoaded, loadCatalog } = await freshCatalogs();
    const hiLatn = await loadCatalog("hi-Latn");
    expect(isCatalogLoaded("hi-Latn")).toBe(true);
    expect(hiLatn["choice.yes"]).toBeDefined();
    expect(await loadCatalog("en-IN")).toBe(await loadCatalog("en"));
  });

  it("keeps surface overlays merged when a locale loads after registration", async () => {
    const { CATALOGS, loadCatalog, mergeCatalog } = await freshCatalogs();
    mergeCatalog("ta", parseCatalog("ta", { "surface.probe": { text: "probe", review: "machine_draft", clinical: null } }));
    expect(CATALOGS.get("ta")?.["surface.probe"]).toBeUndefined();
    const ta = await loadCatalog("ta");
    expect(ta["surface.probe"]?.text).toBe("probe");
  });
});
