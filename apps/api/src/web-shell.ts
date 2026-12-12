import { serveStatic } from "@hono/node-server/serve-static";
import type { Hono } from "hono";
import { isApiRoutePath } from "./middleware/security-headers.js";

export interface WebShellOptions {
  readonly webDist: string;
  readonly indexHtml: string;
  /** App-class headers from securityHeadersFor("app", ...). Cache-Control is refined per path below. */
  readonly headers: Readonly<Record<string, string>>;
}

/**
 * Serves the built web app from the same origin. API/SCIM paths keep the API
 * header class from createApp; everything else gets the app-shell class.
 * Hashed assets are immutable; the HTML shell and service worker revalidate.
 */
export function registerWebShell(app: Hono, opts: WebShellOptions): void {
  const { webDist, indexHtml: shell, headers } = opts;
  app.use("*", async (c, next) => {
    if (isApiRoutePath(c.req.path)) {
      await next();
      return;
    }
    for (const [name, value] of Object.entries(headers)) {
      if (name.toLowerCase() === "cache-control") continue;
      c.header(name, value);
    }
    c.header(
      "Cache-Control",
      c.req.path.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    );
    await next();
  });
  app.use("*", serveStatic({ root: webDist }));
  app.get("*", (c) => (isApiRoutePath(c.req.path) ? c.notFound() : c.html(shell)));
}
