import { mergeCatalog } from "../i18n/catalogs";
import { parseCatalog } from "../i18n/catalog";
import arStrings from "./strings/ar.json";
import enStrings from "./strings/en.json";
import esStrings from "./strings/es.json";
import frStrings from "./strings/fr.json";
import hiStrings from "./strings/hi.json";
import hiLatnStrings from "./strings/hi-Latn.json";
import taStrings from "./strings/ta.json";

/**
 * Family/Share/Contribute strings, split out of the main catalogs for the
 * initial-bundle size budget (gate fix on prep/family-on-integration).
 *
 * The main catalogs (`src/i18n/strings/*.json`) intentionally do NOT carry
 * the 74 `family.*`/`share.*`/`contribute.*` keys: importing this module
 * merges them into the shared `CATALOGS` records through `mergeCatalog`
 * (parsed + validated through the same `parseCatalog` gate), so the sync
 * `resolveString` API and rendered text are unchanged. If that locale's
 * catalog chunk loads after this module, the merge is replayed when it
 * arrives. Only the lazy family route chunks import this module.
 */

const FAMILY_RAW: Readonly<Record<string, unknown>> = {
  en: enStrings,
  hi: hiStrings,
  "hi-Latn": hiLatnStrings,
  ta: taStrings,
  ar: arStrings,
  fr: frStrings,
  es: esStrings,
};

let registered = false;

/** Idempotently merge the family catalogs into the shared locale catalogs. */
export function registerFamilyStrings(): void {
  if (registered) return;
  registered = true;
  for (const [tag, raw] of Object.entries(FAMILY_RAW)) {
    mergeCatalog(tag, parseCatalog(tag, raw));
  }
}

registerFamilyStrings();
