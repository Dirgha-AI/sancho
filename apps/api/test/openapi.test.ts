import { ROUTE_TEMPLATES } from "@sancho/core";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { openApiDocument } from "../src/openapi.js";

/**
 * Guards the hand-maintained OpenAPI document against route drift:
 * every implemented core route template must be documented, and every
 * documented path must be either an implemented core template or a known
 * extra server route (voice/crew/SCIM/meta).
 *
 * Two core templates are deliberately excluded: the web client references
 * them, but the server implements no route yet (they 404 today), so the
 * public contract must not advertise them as available.
 */
const UNIMPLEMENTED = new Set(["/v1/cases/:id/consultation", "/v1/navigator/query"]);

const EXTRA_PATHS = new Set([
  "/v1/openapi.json",
  "/v1/voice/status",
  "/v1/voice/session",
  "/v1/crew/run",
  "/v1/scim/v2/Users",
  "/v1/scim/v2/Users/{id}",
  "/scim/v2/Users",
  "/scim/v2/Users/{id}",
]);

function toOpenApiPath(template: string): string {
  return template.replaceAll(":id", "{id}");
}

describe("GET /v1/openapi.json", () => {
  it("serves the OpenAPI document", async () => {
    const app = createApp({ demoMode: true });
    const response = await app.request("/v1/openapi.json");
    expect(response.status).toBe(200);
    const body = (await response.json()) as { openapi: string; info: { title: string }; paths: object };
    expect(body.openapi).toBe("3.1.0");
    expect(body.info.title).toBe("Sancho API");
    expect(body.paths).toHaveProperty("/v1/health");
  });

  it("documents every implemented core route template", () => {
    const paths = openApiDocument.paths as Record<string, unknown>;
    for (const template of Object.keys(ROUTE_TEMPLATES)) {
      if (UNIMPLEMENTED.has(template)) continue;
      expect(paths, `missing documented path for ${template}`).toHaveProperty(toOpenApiPath(template));
    }
  });

  it("documents no phantom paths beyond implemented routes", () => {
    const implemented = new Set(
      Object.keys(ROUTE_TEMPLATES)
        .filter((template) => !UNIMPLEMENTED.has(template))
        .map(toOpenApiPath),
    );
    for (const path of Object.keys(openApiDocument.paths as Record<string, unknown>)) {
      expect(implemented.has(path) || EXTRA_PATHS.has(path), `undocumented phantom path ${path}`).toBe(true);
    }
  });

  it("describes the structured error envelope", () => {
    const components = openApiDocument.components as { schemas: Record<string, unknown> };
    expect(components.schemas).toHaveProperty("ErrorBody");
  });
});
