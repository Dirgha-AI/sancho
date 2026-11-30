/**
 * Returns the canonical BCP-47 spelling of a tag: `_` becomes `-`, the language is lower case, a four-letter
 * script is title case, a two-letter region is upper case, and other subtags are lower case.
 * Matching is done on this form only. The input is not validated here.
 */
export function normaliseLanguageTag(tag: string): string {
  const parts = tag.trim().replaceAll("_", "-").split("-");
  let seenScript = false;
  return parts
    .map((part, index) => {
      if (index === 0) {
        return part.toLowerCase();
      }
      if (!seenScript && /^[a-zA-Z]{4}$/.test(part)) {
        seenScript = true;
        return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
      }
      if (/^[a-zA-Z]{2}$/.test(part)) {
        return part.toUpperCase();
      }
      return part.toLowerCase();
    })
    .join("-");
}

/**
 * Returns the tag with its last subtag removed, or undefined when no subtag is left. Used for region and script
 * fallback: `hi-IN` falls back to `hi`, and `hi-Latn-IN` falls back to `hi-Latn` and then `hi`.
 */
export function parentTag(canonical: string): string | undefined {
  const index = canonical.lastIndexOf("-");
  return index > 0 ? canonical.slice(0, index) : undefined;
}
