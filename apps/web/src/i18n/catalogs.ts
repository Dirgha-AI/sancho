import { parseCatalog, type Catalog } from "./catalog";
import arStrings from "./strings/ar.json";
import enStrings from "./strings/en.json";
import hiStrings from "./strings/hi.json";
import taStrings from "./strings/ta.json";

/** The parsed string catalogs, keyed by BCP-47 tag. Each one is validated when this module loads. */
export const CATALOGS: ReadonlyMap<string, Catalog> = new Map<string, Catalog>([
  ["en", parseCatalog("en", enStrings)],
  ["hi", parseCatalog("hi", hiStrings)],
  ["ta", parseCatalog("ta", taStrings)],
  ["ar", parseCatalog("ar", arStrings)],
]);
