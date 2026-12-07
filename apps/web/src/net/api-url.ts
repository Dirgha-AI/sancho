import { apiPath, type ApiRoute } from "@sancho/core";

/**
 * Resolves a core `apiPath` route against an explicit API base URL.
 *
 * Core's `apiPath` stays origin-free and pure: it validates route templates,
 * path/query parameters, and never lets health data into a URL. This web-layer
 * wrapper only prepends a build-time origin. When no base URL is configured
 * (`VITE_API_BASE_URL` unset), the result is the relative path, unchanged:
 * the browser/PWA build keeps using its own origin (and dev proxy), and a
 * packaged Capacitor build without a configured server fails honestly into
 * the UI's existing unavailable states instead of guessing a destination.
 *
 * The base URL is deployment configuration, never a secret: it must be an
 * http(s) origin (optionally with a path prefix) with no credentials, query,
 * or fragment. Anything else throws `invalid_api_base_url` rather than
 * silently sending patient traffic at a misconfigured destination.
 */
export function normalizeApiBaseUrl(value: string | undefined): string {
  if (value === undefined || value.trim() === "") {
    return "";
  }
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error("invalid_api_base_url");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:") ||
    url.username !== "" ||
    url.password !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    throw new Error("invalid_api_base_url");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/**
 * Builds the request URL for a route. `baseUrl` overrides the build-time
 * `VITE_API_BASE_URL` when given (used by callers that already accept an
 * explicit origin, and by tests); pass "" to force a relative path.
 */
export function resolveApiUrl(
  route: ApiRoute,
  params: Readonly<Record<string, unknown>>,
  baseUrl?: string,
): string {
  const path = apiPath(route, params);
  const base = baseUrl === undefined ? normalizeApiBaseUrl(import.meta.env.VITE_API_BASE_URL) : normalizeApiBaseUrl(baseUrl);
  return `${base}${path}`;
}

/** `resolveApiUrl` with the build-time base URL. Prefer this at call sites. */
export function apiUrl(route: ApiRoute, params: Readonly<Record<string, unknown>>): string {
  return resolveApiUrl(route, params);
}
