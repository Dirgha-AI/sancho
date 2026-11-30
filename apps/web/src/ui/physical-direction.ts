/**
 * Finds physical direction in styles: Tailwind classes such as `ml-` or `text-left`, and CSS properties
 * such as `margin-left`. Layout must use logical properties (ms-, me-, ps-, pe-, start-, end-, text-start),
 * so that `dir="rtl"` flips it. Used by logical.test.ts and logical.property.test.ts.
 */

/** A class token that names a physical side: ml-, mr-, pl-, pr-, left-, right- (also negative). */
const PHYSICAL_CLASS = /(?<![\w-])-?(?:ml|mr|pl|pr|left|right)-[\w[(]/;
/** Text alignment set to a physical side. */
const PHYSICAL_TEXT_ALIGN = /(?<![\w-])text-(?:left|right)(?![\w-])/;
/** CSS properties with a physical side in their name. */
const PHYSICAL_PROPERTY = /(?:margin|padding|border)-(?:left|right)/;
/** A bare left or right declaration, as in `left: 0;`. */
const PHYSICAL_DECLARATION = /(?<![\w.-])(?:left|right)\s*:\s*[^:\s]/;

/** Returns the first physical direction found in the text, or undefined. */
export function findPhysicalDirection(text: string): string | undefined {
  for (const pattern of [PHYSICAL_CLASS, PHYSICAL_TEXT_ALIGN, PHYSICAL_PROPERTY, PHYSICAL_DECLARATION]) {
    const match = pattern.exec(text);
    if (match !== null) {
      return match[0];
    }
  }
  return undefined;
}
