import { useEffect, useState } from "react";
import { isCatalogLoaded, loadCatalog } from "./catalogs";

/**
 * Loading state for the locale catalogs, for screens that resolve strings
 * directly (outside `useStrings`) for a language they do not control.
 *
 * Returns true once the catalog for `tag` is loaded, and starts the lazy load
 * when it is not. While it is false the caller keeps rendering the English
 * fallback, exactly as before the split, and re-renders with the real locale
 * copy when the chunk arrives.
 */
export function useCatalogReady(tag: string): boolean {
  const [ready, setReady] = useState(() => isCatalogLoaded(tag));
  useEffect(() => {
    let alive = true;
    if (isCatalogLoaded(tag)) {
      setReady(true);
      return () => {
        alive = false;
      };
    }
    setReady(false);
    void loadCatalog(tag).then(() => {
      if (alive) setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [tag]);
  return ready;
}

/**
 * Like `useCatalogReady` for several catalogs at once. `tags` must be a stable
 * array (a module constant), since it is the effect dependency.
 */
export function useCatalogsReady(tags: readonly string[]): boolean {
  const [ready, setReady] = useState(() => tags.every((tag) => isCatalogLoaded(tag)));
  useEffect(() => {
    let alive = true;
    setReady(tags.every((tag) => isCatalogLoaded(tag)));
    void Promise.all(tags.map((tag) => loadCatalog(tag))).then(() => {
      if (alive) setReady(true);
    });
    return () => {
      alive = false;
    };
  }, [tags]);
  return ready;
}
