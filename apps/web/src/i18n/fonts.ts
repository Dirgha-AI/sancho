/** One loader per ISO 15924 script code. Latin uses system fonts, so it has no entry. */
export type ScriptFontLoaders = Readonly<Record<string, () => Promise<unknown>>>;

/** Each import loads one script's CSS, which declares the woff2 faces for weights 400 and 600 only. */
export const SCRIPT_FONTS: ScriptFontLoaders = {
  Deva: () => import("./fonts/devanagari.css"),
  Taml: () => import("./fonts/tamil.css"),
  Arab: () => import("./fonts/arabic.css"),
};

/**
 * Loads the Noto font for one script. It never rejects. It resolves to "system" when the script has no
 * font, or when the import fails, so text stays readable in the system font.
 */
export async function loadScriptFont(
  script: string,
  loaders: ScriptFontLoaders = SCRIPT_FONTS,
): Promise<"loaded" | "system"> {
  if (!Object.hasOwn(loaders, script)) {
    return "system";
  }
  const loader = loaders[script];
  if (loader === undefined) {
    return "system";
  }
  try {
    await loader();
    return "loaded";
  } catch {
    return "system";
  }
}
