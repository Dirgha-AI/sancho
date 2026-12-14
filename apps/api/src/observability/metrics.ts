/**
 * Privacy-safe in-process metrics (X3).
 *
 * Counts only: request totals by status class, by matched route *template*
 * (never a concrete path, so no case ids or other identifiers can appear),
 * and duration histogram buckets. No headers, bodies, query strings, request
 * ids, case content or error text are ever recorded. Cardinality is bounded:
 * unmatched routes collapse to one `unmatched` bucket and distinct templates
 * are capped, so a caller spraying paths cannot grow the maps without bound.
 * Operational probe endpoints (`/v1/health`, `/v1/ready`, `/v1/metrics`) are
 * excluded by the recording middleware so liveness polling cannot drown the
 * application signal.
 */

export const METRICS_MAX_ROUTE_TEMPLATES = 100;

/** Duration bucket upper bounds in ms; the last bucket is everything above it. */
export const METRICS_DURATION_BUCKETS_MS = [10, 50, 250, 1000] as const;

export type MetricsStatusClass = "2xx" | "3xx" | "4xx" | "5xx" | "other";

export interface MetricsSnapshot {
  readonly uptimeSeconds: number;
  readonly requestsTotal: number;
  readonly byStatusClass: Readonly<Record<MetricsStatusClass, number>>;
  readonly byRouteTemplate: Readonly<Record<string, number>>;
  /** Cumulative counts per finite bucket plus `gt1000`. */
  readonly durationBucketsMs: Readonly<Record<string, number>>;
}

const OPERATIONAL_ROUTES: ReadonlySet<string> = new Set(["/v1/health", "/v1/ready", "/v1/metrics"]);

/** Whether a matched route template is an application (countable) route. */
export function isCountableRoute(routeTemplate: string | undefined): boolean {
  return routeTemplate !== undefined && routeTemplate.startsWith("/v1/") && !OPERATIONAL_ROUTES.has(routeTemplate);
}

function statusClass(status: number): MetricsStatusClass {
  if (status >= 200 && status < 300) return "2xx";
  if (status >= 300 && status < 400) return "3xx";
  if (status >= 400 && status < 500) return "4xx";
  if (status >= 500 && status < 600) return "5xx";
  return "other";
}

export class MetricsRegistry {
  private requestsTotal = 0;
  private readonly byStatus: Record<MetricsStatusClass, number> = { "2xx": 0, "3xx": 0, "4xx": 0, "5xx": 0, other: 0 };
  private readonly byRoute = new Map<string, number>();
  private readonly buckets: Record<string, number> = {};
  private readonly startedAtMs: number;
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
    this.startedAtMs = now();
    for (const bound of METRICS_DURATION_BUCKETS_MS) this.buckets[`le${bound}`] = 0;
    this.buckets[`gt${METRICS_DURATION_BUCKETS_MS[METRICS_DURATION_BUCKETS_MS.length - 1]}`] = 0;
  }

  record(routeTemplate: string | undefined, status: number, durationMs: number): void {
    // Operational probes are excluded entirely (see module doc).
    if (routeTemplate !== undefined && OPERATIONAL_ROUTES.has(routeTemplate)) return;
    this.requestsTotal += 1;
    this.byStatus[statusClass(status)] += 1;
    const routeKey =
      routeTemplate !== undefined && isCountableRoute(routeTemplate)
        ? routeTemplate
        : "unmatched";
    if (this.byRoute.has(routeKey)) {
      this.byRoute.set(routeKey, (this.byRoute.get(routeKey) ?? 0) + 1);
    } else if (this.byRoute.size < METRICS_MAX_ROUTE_TEMPLATES || routeKey === "unmatched") {
      this.byRoute.set(routeKey, 1);
    } else {
      this.byRoute.set("other", (this.byRoute.get("other") ?? 0) + 1);
    }
    const safeDuration = Number.isFinite(durationMs) && durationMs >= 0 ? durationMs : 0;
    for (const bound of METRICS_DURATION_BUCKETS_MS) {
      if (safeDuration <= bound) {
        this.buckets[`le${bound}`] = (this.buckets[`le${bound}`] ?? 0) + 1;
        return;
      }
    }
    const last = METRICS_DURATION_BUCKETS_MS[METRICS_DURATION_BUCKETS_MS.length - 1];
    this.buckets[`gt${last}`] = (this.buckets[`gt${last}`] ?? 0) + 1;
  }

  snapshot(): MetricsSnapshot {
    return {
      uptimeSeconds: Math.max(0, Math.floor((this.now() - this.startedAtMs) / 1000)),
      requestsTotal: this.requestsTotal,
      byStatusClass: { ...this.byStatus },
      byRouteTemplate: Object.fromEntries([...this.byRoute.entries()].sort(([a], [b]) => a.localeCompare(b))),
      durationBucketsMs: { ...this.buckets },
    };
  }
}
