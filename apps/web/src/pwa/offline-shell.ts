/**
 * Offline request resolution, mirroring the generated service worker:
 * precached files come from the cache, navigations fall back to the app
 * shell, and API traffic is never answered with HTML.
 */

export interface OfflineShell {
  /** Path of the precached shell, e.g. "index.html" or "/index.html". */
  readonly shell: string;
  /** Paths the precache holds. */
  readonly cached: ReadonlySet<string>;
  /** Paths that must reach the network (defaults to the API prefix). */
  readonly denylist?: readonly RegExp[];
}

export const DEFAULT_DENYLIST: readonly RegExp[] = [/^\/v1\//];

export type OfflineResolution =
  | { readonly source: "cache"; readonly path: string }
  | { readonly source: "shell"; readonly path: string }
  | { readonly source: "network-only"; readonly path: string };

export function isShellReady(shell: OfflineShell): boolean {
  return normalise(shell.shell) !== "" && hasCached(shell, shell.shell);
}

/** Precache keys are relative ("index.html", "assets/x.js"); request paths start with "/". */
function normalise(path: string): string {
  return path.replace(/^\/+/, "");
}

function hasCached(shell: OfflineShell, path: string): boolean {
  if (shell.cached.has(path)) return true;
  const key = normalise(path);
  for (const candidate of shell.cached) {
    if (normalise(candidate) === key) return true;
  }
  return false;
}

/**
 * @param {string} requestPath pathname (query and fragment are ignored)
 * @param {OfflineShell} shell
 * @param {"navigate" | "asset"} mode a missing asset must not receive the HTML shell
 */
export function resolveOfflineRequest(
  requestPath: string,
  shell: OfflineShell,
  mode: "navigate" | "asset" = "navigate",
): OfflineResolution {
  const path = requestPath.split(/[?#]/)[0] || "/";
  if ((shell.denylist ?? DEFAULT_DENYLIST).some((pattern) => pattern.test(path))) {
    return { source: "network-only", path };
  }
  if (hasCached(shell, path)) {
    return { source: "cache", path };
  }
  if (mode === "navigate" && isShellReady(shell)) {
    return { source: "shell", path: shell.shell };
  }
  return { source: "network-only", path };
}
