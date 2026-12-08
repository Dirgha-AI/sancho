/**
 * OpenAPI description of the Sancho API, served at `GET /v1/openapi.json`.
 *
 * Scope honesty: this document lists only routes the server implements.
 * Two core route templates (`/v1/cases/:id/consultation` and
 * `/v1/navigator/query`) exist in `@sancho/core` and are referenced by the
 * web client, but no server route implements them yet (they return 404), so
 * they are deliberately absent here. `test/openapi.test.ts` guards this list
 * against `ROUTE_TEMPLATES` so new server routes cannot ship undocumented.
 *
 * Request/response bodies are validated server-side against `@sancho/core`
 * zod schemas; this document describes shapes at field-group level and
 * points at those schemas rather than duplicating them (and drifting).
 */

const jsonBody = {
  description:
    "JSON object validated against the `@sancho/core` schemas for this route. " +
    "Identifiers in paths are UUIDv4 only; health data never travels in URLs.",
  content: {
    "application/json": {
      schema: { type: "object", additionalProperties: true },
    },
  },
};

const errorResponse = {
  description: "Structured error envelope: { error: { code, message, fields? } } (see apps/api/src/errors.ts).",
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/ErrorBody" },
    },
  },
};

function ok(description: string) {
  return {
    description,
    content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
  };
}

const idParam = {
  name: "id",
  in: "path",
  required: true,
  schema: { type: "string", format: "uuid", description: "Case UUIDv4." },
};

const scimUsers = {
  get: {
    summary: "List SCIM users",
    responses: { "200": ok("SCIM ListResponse of User resources."), default: errorResponse },
  },
  post: {
    summary: "Create SCIM user",
    requestBody: jsonBody,
    responses: { "201": ok("Created User resource."), default: errorResponse },
  },
};

const scimUserById = {
  get: {
    summary: "Get SCIM user by id",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "200": ok("User resource."), default: errorResponse },
  },
  put: {
    summary: "Replace SCIM user",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: jsonBody,
    responses: { "200": ok("Updated User resource."), default: errorResponse },
  },
  patch: {
    summary: "Patch SCIM user",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    requestBody: jsonBody,
    responses: { "200": ok("Updated User resource."), default: errorResponse },
  },
  delete: {
    summary: "Delete SCIM user",
    parameters: [{ name: "id", in: "path", required: true, schema: { type: "string" } }],
    responses: { "204": { description: "Deleted." }, default: errorResponse },
  },
};

export const openApiDocument = {
  openapi: "3.1.0",
  info: {
    title: "Sancho API",
    version: "1.0.0",
    description:
      "Voice-first, offline-capable clinic intake API. Deterministic safety " +
      "rules run before any model call; clinician approvals issue signed " +
      "receipts. Demo mode serves synthetic data only. Tenant context is " +
      "required on case/provider/voice/crew/SCIM routes when JWT auth is " +
      "configured (see GET /v1/capabilities); local demo mode may allow " +
      "unauthenticated use.",
  },
  servers: [{ url: "/", description: "Same origin as the deployment (API and web may be served together)." }],
  tags: [
    { name: "meta", description: "Health, capabilities, and this document." },
    { name: "cases", description: "Intake cases, clinician approval, signed receipts, FHIR export." },
    { name: "providers", description: "ASR, language ID, translation, TTS, OCR, extraction, chat (server-side provider adapters)." },
    { name: "voice", description: "Live voice session status and creation (tap mode when unconfigured)." },
    { name: "crew", description: "Google ADK crew sidecar invocation." },
    { name: "scim", description: "SCIM 2.0 user provisioning at /v1/scim/v2 and /scim/v2." },
  ],
  paths: {
    "/v1/health": {
      get: {
        tags: ["meta"],
        summary: "Liveness and provider configuration (names only, never keys)",
        responses: { "200": ok("Status object: { status, demoMode, providers }.") },
      },
    },
    "/v1/capabilities": {
      get: {
        tags: ["meta"],
        summary: "Provider mode, configured providers, and per-language capabilities",
        responses: { "200": ok("Capabilities object (see @sancho/core CapabilitiesResponse).") },
      },
    },
    "/v1/openapi.json": {
      get: {
        tags: ["meta"],
        summary: "This OpenAPI document",
        responses: { "200": ok("OpenAPI 3.1 description of implemented routes.") },
      },
    },
    "/v1/cases": {
      get: {
        tags: ["cases"],
        summary: "List cases",
        parameters: [
          { name: "status", in: "query", schema: { type: "string", enum: ["needs_review", "approved", "rejected"] } },
          { name: "cursor", in: "query", schema: { type: "string", format: "uuid" } },
        ],
        responses: { "200": ok("Page of cases with optional next cursor."), default: errorResponse },
      },
      post: {
        tags: ["cases"],
        summary: "Create a case (idempotent by case id / Idempotency-Key)",
        requestBody: jsonBody,
        responses: {
          "201": ok("Created case."),
          "200": ok("Existing case returned for a safe retry."),
          default: errorResponse,
        },
      },
    },
    "/v1/cases/{id}": {
      parameters: [idParam],
      get: {
        tags: ["cases"],
        summary: "Get a case by id",
        responses: { "200": ok("Case record."), "404": errorResponse, default: errorResponse },
      },
      delete: {
        tags: ["cases"],
        summary: "Delete a case",
        responses: { "200": ok("Deletion acknowledgement."), "404": errorResponse, default: errorResponse },
      },
    },
    "/v1/cases/{id}/approve": {
      parameters: [idParam],
      post: {
        tags: ["cases"],
        summary: "Clinician approval; issues a signed receipt (pinned-key check when trusted keys are configured)",
        requestBody: jsonBody,
        responses: {
          "200": ok("Approval result including the signed receipt."),
          "403": errorResponse,
          "404": errorResponse,
          "422": errorResponse,
          default: errorResponse,
        },
      },
    },
    "/v1/cases/{id}/receipt": {
      parameters: [idParam],
      get: {
        tags: ["cases"],
        summary: "Fetch the signed receipt for an approved case",
        responses: { "200": ok("SignedReceipt (BLAKE3 + Ed25519, seven fields)."), "404": errorResponse, default: errorResponse },
      },
    },
    "/v1/cases/{id}/fhir": {
      parameters: [idParam],
      get: {
        tags: ["cases"],
        summary: "Export the case as a HL7 FHIR R4 document Bundle (requires clinician bearer token)",
        responses: {
          "200": {
            description: "FHIR R4 Bundle (application/fhir+json).",
            content: { "application/fhir+json": { schema: { type: "object", additionalProperties: true } } },
          },
          "401": errorResponse,
          "404": errorResponse,
          default: errorResponse,
        },
      },
    },
    "/v1/asr": {
      post: {
        tags: ["providers"],
        summary: "Speech-to-text via the configured server-side provider (consent-gated; fixture in demo mode)",
        requestBody: jsonBody,
        responses: {
          "200": ok("Transcript with provenance."),
          "403": errorResponse,
          "422": errorResponse,
          "503": errorResponse,
          default: errorResponse,
        },
      },
    },
    "/v1/lid": {
      post: {
        tags: ["providers"],
        summary: "Language identification for an audio sample (consent-gated)",
        requestBody: jsonBody,
        responses: { "200": ok("Detected language with provenance."), "403": errorResponse, "503": errorResponse, default: errorResponse },
      },
    },
    "/v1/translate": {
      post: {
        tags: ["providers"],
        summary: "Translate text (consent-gated)",
        requestBody: jsonBody,
        responses: { "200": ok("Translated text with provenance."), "403": errorResponse, "503": errorResponse, default: errorResponse },
      },
    },
    "/v1/tts": {
      post: {
        tags: ["providers"],
        summary: "Text-to-speech audio (consent-gated; approved instructions only)",
        requestBody: jsonBody,
        responses: {
          "200": {
            description: "Audio bytes (content type from provider).",
            content: { "audio/*": { schema: { type: "string", format: "binary" } } },
          },
          "403": errorResponse,
          "503": errorResponse,
          default: errorResponse,
        },
      },
    },
    "/v1/ocr": {
      post: {
        tags: ["providers"],
        summary: "Read text candidates from a photo (consent-gated; candidates are unconfirmed)",
        requestBody: jsonBody,
        responses: { "200": ok("Candidate strings with provenance."), "403": errorResponse, "503": errorResponse, default: errorResponse },
      },
    },
    "/v1/extract": {
      post: {
        tags: ["providers"],
        summary: "Extract structured fields from a transcript (drafts only; clinician confirms)",
        requestBody: jsonBody,
        responses: { "200": ok("Extracted fields with provenance."), "403": errorResponse, "503": errorResponse, default: errorResponse },
      },
    },
    "/v1/chat": {
      post: {
        tags: ["providers"],
        summary: "Guided intake chat turn (consent-gated)",
        requestBody: jsonBody,
        responses: { "200": ok("Chat response with provenance."), "401": errorResponse, "403": errorResponse, "503": errorResponse, default: errorResponse },
      },
    },
    "/v1/voice/status": {
      get: {
        tags: ["voice"],
        summary: "Live voice readiness status (requires both LiveKit configuration and the separate voiceEnabled clinical/operational gate; otherwise tap mode)",
        responses: { "200": ok("Voice status object."), default: errorResponse },
      },
    },
    "/v1/voice/session": {
      post: {
        tags: ["voice"],
        summary: "Create a live voice session (requires LiveKit credentials server-side)",
        requestBody: jsonBody,
        responses: { "200": ok("Session details."), "503": errorResponse, default: errorResponse },
      },
    },
    "/v1/crew/run": {
      post: {
        tags: ["crew"],
        summary: "Run the dirgha-crew ADK sidecar (frontline -> safety -> privacy -> brief); provider_unconfigured when no sidecar URL is set",
        requestBody: jsonBody,
        responses: { "200": ok("Crew run result."), "403": errorResponse, "503": errorResponse, default: errorResponse },
      },
    },
    "/v1/scim/v2/Users": scimUsers,
    "/v1/scim/v2/Users/{id}": scimUserById,
    "/scim/v2/Users": scimUsers,
    "/scim/v2/Users/{id}": scimUserById,
  },
  components: {
    securitySchemes: {
      bearerAuth: {
        type: "http",
        scheme: "bearer",
        bearerFormat: "JWT",
        description: "Tenant JWT when auth is configured (see /v1/capabilities). Demo mode may allow unauthenticated local use.",
      },
    },
    schemas: {
      ErrorBody: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message"],
            properties: {
              code: { type: "string", description: "Fixed machine-readable code; never contains request data." },
              message: { type: "string" },
              fields: {
                type: "array",
                items: { type: "string" },
                description: "Zod issue paths only (never values).",
              },
            },
          },
        },
      },
    },
  },
};
