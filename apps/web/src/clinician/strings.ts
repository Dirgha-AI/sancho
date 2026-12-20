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
 * Clinician inbox/home strings, split out of the main catalogs for the
 * initial-bundle size budget (full-landing rehearsal, same pattern as
 * checkin/strings, family/strings and explainer/strings). Importing this
 * module merges the `clinicianInbox.*` / `clinicianHome.*` keys into the
 * shared `CATALOGS` records through `mergeCatalog` (parsed through the same
 * `parseCatalog` gate); if that locale's catalog chunk loads later, the merge
 * is replayed when it arrives, so the sync `resolveString` API and rendered
 * text are unchanged with no loading flash. Only the lazy ClinicianHome chunk
 * imports this module (via the clinician screen components).
 */

const CLINICIAN_RAW: Readonly<Record<string, unknown>> = {
  en: enStrings,
  hi: hiStrings,
  "hi-Latn": hiLatnStrings,
  ta: taStrings,
  ar: arStrings,
  fr: frStrings,
  es: esStrings,
};

let registered = false;

/** Idempotently merge the clinician catalogs into the shared locale catalogs. */
export function registerClinicianStrings(): void {
  if (registered) return;
  registered = true;
  for (const [tag, raw] of Object.entries(CLINICIAN_RAW)) {
    mergeCatalog(tag, parseCatalog(tag, raw));
  }
}

registerClinicianStrings();
