/** The four languages the gallery shows. These are the demo languages in the registry. */
export const GALLERY_LANGUAGES = ["en", "hi", "ta", "ar"] as const;
export type GalleryLanguage = (typeof GALLERY_LANGUAGES)[number];

export interface GalleryOptions {
  readonly lang: GalleryLanguage;
  readonly theme: "light" | "dark";
  readonly text: "default" | "large";
  /** When true, each string gets a filler of 40% of its length (Requirement 4.3). */
  readonly stretch: boolean;
}

/** True only for "/design" and "/design/". */
export function isDesignRoute(pathname: string): boolean {
  return pathname === "/design" || pathname === "/design/";
}

/** Reads the gallery options from a query string. Unknown or missing values use the defaults. */
export function parseGalleryOptions(search: string): GalleryOptions {
  const params = new URLSearchParams(search);
  const lang = params.get("lang");
  const theme = params.get("theme");
  const text = params.get("text");
  const stretch = params.get("stretch");
  return {
    lang: (GALLERY_LANGUAGES as readonly string[]).includes(lang ?? "") ? (lang as GalleryLanguage) : "en",
    theme: theme === "dark" ? "dark" : "light",
    text: text === "large" ? "large" : "default",
    stretch: stretch === "1",
  };
}

/** Builds the gallery URL for one configuration. The query holds only display options, never health data. */
export function galleryHref(options: GalleryOptions): string {
  const params = new URLSearchParams({
    lang: options.lang,
    theme: options.theme,
    text: options.text,
    stretch: options.stretch ? "1" : "0",
  });
  return `/design/?${params.toString()}`;
}
