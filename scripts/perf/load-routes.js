/**
 * k6 load test for the main PWA routes of the Sancho web app.
 *
 * Each VU loads the four main PWA screens a browser would request -
 * GET /, /intake, /clinician, /research - then waits 1 s, so 100 VUs means
 * 100 concurrent visitors, not 100 requests.
 *
 * Run (k6 is NOT installed by this repository; install it on the
 * load-generator machine first - see scripts/perf/README.md):
 *
 *   BASE_URL=http://localhost:4000 k6 run scripts/perf/load-routes.js
 *
 * BASE_URL is the app origin only (no path, a trailing slash is stripped).
 * The default matches the local demo/Docker port documented in the README.
 *
 * Thresholds (the gate):
 *   - p95 of HTTP request duration < 2 s
 *   - failed HTTP requests < 1 %
 * A threshold breach makes k6 exit non-zero, so CI can gate on the exit code.
 *
 * This measures the app origin under load only. It does not exercise /v1
 * API calls, providers, or the Android shell; the API-side harness is
 * `npm run load-baseline` (scripts/load-baseline.mjs).
 */
import http from "k6/http";
import { check, sleep } from "k6";

const BASE_URL = (__ENV.BASE_URL ?? "http://localhost:4000").replace(/\/+$/, "");

/** The main PWA routes: home, intake chat, clinician queue, research plan. */
const ROUTES = ["/", "/intake", "/clinician", "/research"];

export const options = {
  scenarios: {
    pwa_routes: {
      executor: "ramping-vus",
      startVUs: 0,
      stages: [
        { duration: "2m", target: 100 }, // ramp 0 -> 100 VUs over 2 minutes
        { duration: "3m", target: 100 }, // hold at 100 VUs
        { duration: "30s", target: 0 }, // ramp down
      ],
      gracefulRampDown: "10s",
    },
  },
  thresholds: {
    http_req_duration: ["p95<2000"], // p95 under 2 s
    http_req_failed: ["rate<0.01"], // error rate under 1 %
  },
};

export default function () {
  for (const route of ROUTES) {
    const response = http.get(`${BASE_URL}${route}`, {
      tags: { page: route },
    });
    check(response, {
      [`${route} returns 200`]: (r) => r.status === 200,
    });
  }
  sleep(1);
}
