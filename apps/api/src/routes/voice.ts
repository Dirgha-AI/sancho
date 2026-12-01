import { VoiceSessionRequestSchema, VoiceStatusResponseSchema, type VoiceSessionResponse } from "@sancho/core";
import type { Hono } from "hono";
import type { Context } from "hono";
import { AccessToken, RoomServiceClient } from "livekit-server-sdk";
import { ApiError, issuePaths } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { requireCloudConsent } from "../middleware/consent.js";
import { readTenantContext, requireTenantAction, type TenantAuthOptions } from "../middleware/tenant.js";
import type { CaseStore } from "../store/case-store.js";

export interface LiveKitOptions {
  /** Where the server talks to LiveKit. `ws://` or `wss://`. */
  readonly url: string;
  readonly apiKey: string;
  readonly apiSecret: string;
  /** What the browser dials. Derived from the request host when unset. */
  readonly publicUrl?: string;
}

const TOKEN_TTL_SECONDS = 600;
const LANGUAGES = new Set(["hi-Latn", "hi", "en"]);

function wsToHttp(url: string): string {
  return url.replace(/^ws:/, "http:").replace(/^wss:/, "https:");
}

/**
 * What the patient's browser opens. Compose cannot know the host's public name, so the default follows the request
 * host and swaps the app port for LiveKit's. A deployment behind TLS sets `VOICE_PUBLIC_WS_URL` instead.
 */
function publicWsUrl(c: Context, configured: string | undefined): string {
  if (configured !== undefined && configured.trim().length > 0) return configured.trim();
  const host = c.req.header("host") ?? "localhost";
  const hostname = host.includes(":") ? host.slice(0, host.lastIndexOf(":")) : host;
  const secure = (c.req.header("x-forwarded-proto") ?? "").includes("https");
  return `${secure ? "wss" : "ws"}://${hostname}:7880`;
}

/**
 * Issues a LiveKit room token for one case.
 *
 * The consent checks run first, in this order, and a failure returns before any token exists: a token is never handed
 * out and then revoked. The room name is derived from the case id, so a reconnect storm joins the same room instead of
 * creating a second consultation.
 */
export function registerVoiceRoutes(
  app: Hono,
  store: CaseStore,
  livekit: LiveKitOptions | null,
  demoMode: boolean,
  auth: TenantAuthOptions,
): void {
  const requireCloud = requireCloudConsent(store);

  app.get("/v1/voice/status", (c) => {
    readTenantContext(c, demoMode, auth);
    return c.json(
      VoiceStatusResponseSchema.parse({
        available: livekit !== null,
        model: livekit === null ? null : "local-scripted",
        reason: livekit === null ? "unconfigured" : "ready",
      }),
    );
  });

  app.post("/v1/voice/session", async (c) => {
    const body = await readBoundedJson(c.req.raw, LIMITS.jsonBytes);
    const parsed = VoiceSessionRequestSchema.safeParse(body);
    if (!parsed.success) {
      throw new ApiError("invalid_request", issuePaths(parsed.error.issues));
    }
    if (livekit === null) {
      throw new ApiError("provider_unconfigured");
    }
    const context = readTenantContext(c, demoMode, auth);
    requireTenantAction(context, "case_write", context.organizationId);

    const request = parsed.data;
    await requireCloud(request.consentId, context.organizationId);
    if (!(await store.hasConsent(request.microphoneConsentId, "microphone", context.organizationId))) {
      throw new ApiError("consent_required");
    }

    const room = `intake-${request.caseId}`;
    const services = new RoomServiceClient(wsToHttp(livekit.url), livekit.apiKey, livekit.apiSecret);
    try {
      await services.createRoom({
        name: room,
        // The agent reads the language and case from here; the browser never sends it in a data packet.
        metadata: JSON.stringify({ caseId: request.caseId, language: request.languageTag }),
        emptyTimeout: 300,
        maxParticipants: 4,
      });
    } catch {
      // A room for this case already exists, which is the idempotent case: rejoin it.
    }

    const access = new AccessToken(livekit.apiKey, livekit.apiSecret, {
      identity: `patient-${request.caseId}`,
      name: "patient",
      ttl: TOKEN_TTL_SECONDS,
    });
    access.addGrant({
      roomJoin: true,
      room,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
    });

    const response: VoiceSessionResponse = {
      url: publicWsUrl(c, livekit.publicUrl),
      token: await access.toJwt(),
      room,
      expiresAtISO: new Date(Date.now() + TOKEN_TTL_SECONDS * 1000).toISOString(),
      model: "local-scripted",
    };
    return c.json(response);
  });
}

export function languageSupported(tag: string): boolean {
  return LANGUAGES.has(tag);
}
