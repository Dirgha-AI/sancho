/**
 * Display preferences that hold no health data. Large text is the only one in spec 03 (design D5).
 * Storage access can throw in private modes, so every function here treats an error as the default setting.
 */

export const LARGE_TEXT_KEY = "vc.largeText";

/** Reads the large-text setting. Only the exact value "true" turns it on. */
export function readLargeText(storage: Pick<Storage, "getItem"> | undefined): boolean {
  if (storage === undefined) {
    return false;
  }
  try {
    return storage.getItem(LARGE_TEXT_KEY) === "true";
  } catch {
    return false;
  }
}

/** Saves the large-text setting. A storage error is ignored, so the app keeps running. */
export function writeLargeText(storage: Pick<Storage, "setItem"> | undefined, on: boolean): void {
  if (storage === undefined) {
    return;
  }
  try {
    storage.setItem(LARGE_TEXT_KEY, on ? "true" : "false");
  } catch {
    // Ignored on purpose: the setting falls back to the default on the next load.
  }
}

/** Sets `data-text` on the root element. The CSS in ui/theme.css uses it to switch to 22 px text. */
export function applyTextSize(root: Pick<HTMLElement, "setAttribute">, on: boolean): void {
  root.setAttribute("data-text", on ? "large" : "default");
}

/** Returns the page's localStorage, or undefined when the browser blocks access to it. */
export function browserStorage(): Storage | undefined {
  try {
    return typeof window === "undefined" ? undefined : window.localStorage;
  } catch {
    return undefined;
  }
}
