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
 * Check-in strings, split out of the main catalogs for the initial-bundle
 * size budget (landing-sequence rehearsal, same pattern as family/strings).
 * Importing this module registers the `checkin.*` keys into the shared
 * `CATALOGS` records synchronously at chunk eval (parsed through the same
 * `parseCatalog` gate), before any check-in screen renders — the sync
 * `resolveString` API and rendered text are unchanged, no loading flash.
 * Only the lazy check-in route chunk imports this module.
 */

const CHECKIN_RAW: Readonly<Record<string, unknown>> = {
  en: enStrings,
  hi: hiStrings,
  "hi-Latn": hiLatnStrings,
  ta: taStrings,
  ar: arStrings,
  fr: frStrings,
  es: esStrings,
};

let registered = false;

/** Idempotently merge the check-in catalogs into the shared locale catalogs. */
export function registerCheckinStrings(): void {
  if (registered) return;
  registered = true;
  for (const [tag, raw] of Object.entries(CHECKIN_RAW)) {
    const catalog = CATALOGS.get(tag);
    if (catalog === undefined) continue;
    Object.assign(catalog, parseCatalog(tag, raw));
  }
}

registerCheckinStrings();
