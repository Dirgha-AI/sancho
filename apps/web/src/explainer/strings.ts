import { CATALOGS } from "../i18n/catalogs";
import { parseCatalog } from "../i18n/catalog";
import arStrings from "./strings/ar.json";
import enStrings from "./strings/en.json";
import esStrings from "./strings/es.json";
import frStrings from "./strings/fr.json";
import hiStrings from "./strings/hi.json";
import hiLatnStrings from "./strings/hi-Latn.json";
import taStrings from "./strings/ta.json";

/**
 * Explainer strings, split out of the main catalogs for the initial-bundle
 * size budget (full-landing rehearsal, same pattern as checkin/strings and
 * family/strings). Importing this module registers the `explainer.*` keys
 * into the shared `CATALOGS` records synchronously at chunk eval (parsed
 * through the same `parseCatalog` gate), before any explainer screen
 * renders — the sync `resolveString` API and rendered text are unchanged,
 * no loading flash. Only the lazy explainer route chunk imports this module
 * (via the explainer screen components).
 */

const EXPLAINER_RAW: Readonly<Record<string, unknown>> = {
  en: enStrings,
  hi: hiStrings,
  "hi-Latn": hiLatnStrings,
  ta: taStrings,
  ar: arStrings,
  fr: frStrings,
  es: esStrings,
};

let registered = false;

/** Idempotently merge the explainer catalogs into the shared locale catalogs. */
export function registerExplainerStrings(): void {
  if (registered) return;
  registered = true;
  for (const [tag, raw] of Object.entries(EXPLAINER_RAW)) {
    const catalog = CATALOGS.get(tag);
    if (catalog === undefined) continue;
    Object.assign(catalog, parseCatalog(tag, raw));
  }
}

registerExplainerStrings();
