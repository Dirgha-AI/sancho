import { CATALOG_TAGS, preloadCatalogs } from "./catalogs";

// Web tests read the shared catalogs synchronously (`CATALOGS.get(...)`), so
// preload every locale before any test file runs. The lazy split itself is
// covered by catalogs.test.ts, which resets the module graph.
await preloadCatalogs(CATALOG_TAGS);
