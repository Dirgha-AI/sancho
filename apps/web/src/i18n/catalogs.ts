import { parseCatalog, type Catalog } from "./catalog";
import enStrings from "./strings/en.json";
import hiStrings from "./strings/hi.json";

/**
 * Locale catalogs loaded on every route: English is the universal fallback,
 * and Hindi is the clinical fallback (design D2). Every other locale is a
 * separate lazy chunk, fetched when it becomes the active language, so the
 * initial route only carries the fallback copy.
 */
export const EAGER_CATALOG_TAGS = ["en", "hi"] as const;

/** Every locale with a main catalog. Keep in sync with `strings/*.json` and the language registry. */
export const CATALOG_TAGS = ["en", "hi", "hi-Latn", "ta", "ar", "fr", "es"] as const;

const CATALOG_TAG_SET: ReadonlySet<string> = new Set(CATALOG_TAGS);

/** One dynamic import per non-eager locale: Vite emits one chunk per catalog. */
const LAZY_LOADERS: Readonly<Record<string, () => Promise<{ default: unknown }>>> = {
  "hi-Latn": () => import("./strings/hi-Latn.json"),
  ta: () => import("./strings/ta.json"),
  ar: () => import("./strings/ar.json"),
  fr: () => import("./strings/fr.json"),
  es: () => import("./strings/es.json"),
};

/**
 * The catalog tag for a language: the exact tag when it has a catalog,
 * otherwise its base language (`en-US` -> `en`), otherwise English. This is
 * static, so it is correct before a lazy catalog has loaded.
 */
export function catalogTag(tag: string): string {
  if (CATALOG_TAG_SET.has(tag)) return tag;
  const base = tag.split("-")[0] ?? "en";
  return CATALOG_TAG_SET.has(base) ? base : "en";
}

const catalogs = new Map<string, Catalog>([
  ["en", parseCatalog("en", enStrings)],
  ["hi", parseCatalog("hi", hiStrings)],
]);
const pending = new Map<string, Promise<Catalog>>();
/** Surface catalogs merged before their locale loaded; replayed when it does. */
const overlays = new Map<string, Catalog[]>();
const unavailable = new Set<string>();
const fallbackPromises = new Map<string, Promise<Catalog>>();

/**
 * The catalogs loaded so far, keyed by BCP-47 tag. This is a live view, not a
 * snapshot: `loadCatalog` adds locales as they arrive and the surface
 * registries (`explainer/strings`, `checkin/strings`, `clinician/strings`,
 * `research/strings`, `family/strings`) merge their keys in through
 * `mergeCatalog`.
 */
export const CATALOGS: ReadonlyMap<string, Catalog> = catalogs;

function englishCatalog(): Catalog {
  const english = catalogs.get("en");
  if (english === undefined) throw new Error("the English catalog is eager and must be loaded");
  return english;
}

/** True when the catalog for `tag` (or its base language) is already loaded. */
export function isCatalogLoaded(tag: string): boolean {
  return catalogs.has(catalogTag(tag));
}

function startLoad(tag: string): Promise<Catalog> {
  const loader = LAZY_LOADERS[tag];
  if (loader === undefined) return Promise.resolve(englishCatalog());
  const promise = loader()
    .then((module) => {
      const catalog = parseCatalog(tag, module.default);
      for (const overlay of overlays.get(tag) ?? []) Object.assign(catalog, overlay);
      catalogs.set(tag, catalog);
      return catalog;
    })
    .catch(() => {
      // A locale chunk that cannot be fetched degrades to English instead of
      // blanking the app; the tag is not retried until the next full load.
      unavailable.add(tag);
      return englishCatalog();
    })
    .finally(() => {
      pending.delete(tag);
    });
  pending.set(tag, promise);
  return promise;
}

/**
 * Loads one locale catalog, idempotently. Regional tags load their base
 * catalog; a tag with no catalog resolves to English.
 */
export function loadCatalog(tag: string): Promise<Catalog> {
  const base = catalogTag(tag);
  const loaded = catalogs.get(base);
  if (loaded !== undefined) return Promise.resolve(loaded);
  if (unavailable.has(base)) {
    // One stable resolved promise per tag: React's `use()` caches on the
    // promise object, so a fresh promise on every render would suspend forever.
    let fallback = fallbackPromises.get(base);
    if (fallback === undefined) {
      fallback = Promise.resolve(englishCatalog());
      fallbackPromises.set(base, fallback);
    }
    return fallback;
  }
  return pending.get(base) ?? startLoad(base);
}

/** Loads several catalogs in parallel (idempotent). */
export async function preloadCatalogs(tags: readonly string[]): Promise<void> {
  await Promise.all(tags.map((tag) => loadCatalog(tag)));
}

/**
 * Merges a surface catalog into one locale now, and again when that locale
 * finishes loading later: surface modules evaluate on lazy routes, so either
 * order is possible and neither may drop the extra keys.
 */
export function mergeCatalog(tag: string, overlay: Catalog): void {
  const base = catalogTag(tag);
  const list = overlays.get(base) ?? [];
  list.push(overlay);
  overlays.set(base, list);
  const current = catalogs.get(base);
  if (current !== undefined) Object.assign(current, overlay);
}
