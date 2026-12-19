import { parseCatalog, type Catalog } from "./catalog";
import arStrings from "./strings/ar.json";
import enStrings from "./strings/en.json";
import esStrings from "./strings/es.json";
import frStrings from "./strings/fr.json";
import hiStrings from "./strings/hi.json";
import hiLatnStrings from "./strings/hi-Latn.json";
import taStrings from "./strings/ta.json";

/** The parsed string catalogs, keyed by BCP-47 tag. Each one is validated when this module loads. */
export const CATALOGS: ReadonlyMap<string, Catalog> = new Map<string, Catalog>([
  ["en", parseCatalog("en", enStrings)],
  ["hi", parseCatalog("hi", hiStrings)],
  ["hi-Latn", parseCatalog("hi-Latn", hiLatnStrings)],
  ["ta", parseCatalog("ta", taStrings)],
  ["ar", parseCatalog("ar", arStrings)],
  ["fr", parseCatalog("fr", frStrings)],
  ["es", parseCatalog("es", esStrings)],
]);
