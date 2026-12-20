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
 * Research strings, split out of the main catalogs for the initial-bundle
 * size budget (one-Sancho consolidation, same pattern as checkin/strings,
 * clinician/strings, family/strings and explainer/strings). Importing this
 * module registers the `research.*` keys into the shared `CATALOGS`
 * records synchronously at chunk eval (parsed through the same
 * `parseCatalog` gate), before any research screen renders — the sync
 * `resolveString` API and rendered text are unchanged, no loading flash.
 * Only the lazy research route chunk imports this module (via the
 * research screen components).
 */

const RESEARCH_RAW: Readonly<Record<string, unknown>> = {
  en: enStrings,
  hi: hiStrings,
  "hi-Latn": hiLatnStrings,
  ta: taStrings,
  ar: arStrings,
  fr: frStrings,
  es: esStrings,
};

let registered = false;

/** Idempotently merge the research catalogs into the shared locale catalogs. */
export function registerResearchStrings(): void {
  if (registered) return;
  registered = true;
  for (const [tag, raw] of Object.entries(RESEARCH_RAW)) {
    const catalog = CATALOGS.get(tag);
    if (catalog === undefined) continue;
    Object.assign(catalog, parseCatalog(tag, raw));
  }
}

registerResearchStrings();
