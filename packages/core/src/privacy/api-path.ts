import { CaseStatus } from "../case/schemas.js";
import { UuidV4 } from "../case/primitives.js";
import { ApiPathError } from "../errors.js";

interface RouteTemplate {
  /** Path parameter names, in the order they appear in the template. Each one must be a UUID v4. */
  readonly pathParams: readonly string[];
  /** Query parameters allowed on this route. Only the case list accepts any. */
  readonly queryParams: readonly string[];
}

/**
 * The only routes `apiPath` can build. Each key is the path template, as the specs and FINAL-PLAN section 5 write it,
 * for example `/v1/cases/:id`. The HTTP method is not part of the key. The routes come from spec 06 requirement 1.1,
 * and `/v1/navigator/query` is the navigator route.
 */
export const ROUTE_TEMPLATES = {
  "/v1/health": { pathParams: [], queryParams: [] },
  "/v1/asr": { pathParams: [], queryParams: [] },
  "/v1/asr/stream": { pathParams: [], queryParams: [] },
  "/v1/translate": { pathParams: [], queryParams: [] },
  "/v1/tts": { pathParams: [], queryParams: [] },
  "/v1/ocr": { pathParams: [], queryParams: [] },
  "/v1/extract": { pathParams: [], queryParams: [] },
  "/v1/lid": { pathParams: [], queryParams: [] },
  "/v1/cases": { pathParams: [], queryParams: ["status", "cursor"] },
  "/v1/cases/:id": { pathParams: ["id"], queryParams: [] },
  "/v1/cases/:id/approve": { pathParams: ["id"], queryParams: [] },
  "/v1/cases/:id/receipt": { pathParams: ["id"], queryParams: [] },
  "/v1/cases/:id/fhir": { pathParams: ["id"], queryParams: [] },
  "/v1/cases/:id/consultation": { pathParams: ["id"], queryParams: [] },
  "/v1/capabilities": { pathParams: [], queryParams: [] },
  "/v1/chat": { pathParams: [], queryParams: [] },
  "/v1/navigator/query": { pathParams: [], queryParams: [] },
} as const satisfies Record<string, RouteTemplate>;

export type ApiRoute = keyof typeof ROUTE_TEMPLATES;

function isRoute(route: string): route is ApiRoute {
  return Object.hasOwn(ROUTE_TEMPLATES, route);
}

/**
 * Builds a request path from a path template. Path parameters must be UUID v4 strings. A query string is allowed only
 * on `/v1/cases`, where `status` must be a case status and `cursor` must be a UUID v4. Any other parameter, value or
 * route throws `ApiPathError` with a fixed message, so health data cannot reach a URL.
 */
export function apiPath(route: ApiRoute, params: Readonly<Record<string, unknown>>): string {
  // The type rules out unknown routes at compile time. This check covers untyped callers at run time.
  if (!isRoute(route)) {
    throw new ApiPathError();
  }
  const template: RouteTemplate = ROUTE_TEMPLATES[route];
  const allowed = new Set([...template.pathParams, ...template.queryParams]);
  for (const [name, value] of Object.entries(params)) {
    if (!allowed.has(name)) {
      if (value === undefined) {
        continue;
      }
      throw new ApiPathError();
    }
  }

  let path: string = route;
  for (const name of template.pathParams) {
    const value = params[name];
    if (typeof value !== "string" || !UuidV4.safeParse(value).success) {
      throw new ApiPathError();
    }
    path = path.replace(`:${name}`, value);
  }

  const query = new URLSearchParams();
  for (const name of template.queryParams) {
    const value = params[name];
    if (value === undefined) {
      continue;
    }
    if (name === "status") {
      const status = CaseStatus.safeParse(value);
      if (!status.success) {
        throw new ApiPathError();
      }
      query.set("status", status.data);
    } else if (name === "cursor") {
      if (typeof value !== "string" || !UuidV4.safeParse(value).success) {
        throw new ApiPathError();
      }
      query.set("cursor", value);
    }
  }
  const search = query.toString();
  return search.length > 0 ? `${path}?${search}` : path;
}
