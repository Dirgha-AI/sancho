import type { CallProvider, CallRole } from "@sancho/core";
import { AccessToken, RoomServiceClient } from "livekit-server-sdk";

/**
 * LiveKit implementation of the call port. This module is the only place
 * telemedicine code imports LiveKit types; the deterministic session layer
 * in @sancho/core never does. The adapter is constructed only when the
 * full explicit env config is present, and no live SFU call is made by
 * this milestone: construction and env refusal are contract-tested, room
 * and token methods are compile-checked only. See docs/telemedicine.md.
 *
 * Integrated, not built (POLICY.md): livekit-server-sdk 2.20.1 is the
 * maintained Apache-2.0 upstream already pinned in docs/licences.md. The
 * SFU, TURN, auth tokens and egress machinery stay upstream; Sancho owns
 * the consent gate, lifecycle and receipts around it.
 */

export class CallProviderConfigError extends Error {
  readonly missing: readonly string[];

  constructor(missing: readonly string[], detail?: string) {
    super(detail ?? `call provider config missing: ${missing.join(", ")}`);
    this.name = "CallProviderConfigError";
    this.missing = missing;
  }
}

/**
 * Recording egress needs an output destination (local filepath or object
 * storage), which is an undecided Salik blocker. Until it is configured
 * the adapter refuses to record by name instead of guessing a target;
 * the deterministic layer's fallback then degrades the session to the
 * unrecorded intake path.
 */
export class RecordingEgressNotConfiguredError extends Error {
  constructor() {
    super("recording egress output is not configured; see docs/telemedicine.md blockers");
    this.name = "RecordingEgressNotConfiguredError";
  }
}

export interface LiveKitCallConfig {
  readonly endpoint: string;
  readonly apiKey: string;
  readonly apiSecret: string;
}

const ENV_NAMES = {
  endpoint: "LIVEKIT_URL",
  apiKey: "LIVEKIT_API_KEY",
  apiSecret: "LIVEKIT_API_SECRET",
} as const;

const TOKEN_TTL_SECONDS = 600;

function wsToHttp(url: string): string {
  return url.replace(/^ws:/, "http:").replace(/^wss:/, "https:");
}

function isCallEndpoint(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "ws:" || url.protocol === "wss:" || url.protocol === "http:" || url.protocol === "https:") &&
      url.username.length === 0 &&
      url.password.length === 0
    );
  } catch {
    return false;
  }
}

/**
 * Resolves LiveKit config from an env record. No variables set means no
 * call provider (`null`, the caller degrades to the fallback state). A
 * partial set fails closed by name: the error lists the missing variable
 * names and never any value.
 */
export function resolveLiveKitCallConfig(
  env: Readonly<Record<string, string | undefined>>,
): LiveKitCallConfig | null {
  const endpoint = (env[ENV_NAMES.endpoint] ?? "").trim();
  const apiKey = (env[ENV_NAMES.apiKey] ?? "").trim();
  const apiSecret = (env[ENV_NAMES.apiSecret] ?? "").trim();
  const values: Record<keyof typeof ENV_NAMES, string> = { endpoint, apiKey, apiSecret };
  const present = Object.values(values).filter((value) => value.length > 0);
  if (present.length === 0) {
    return null;
  }
  const missing = (Object.keys(ENV_NAMES) as (keyof typeof ENV_NAMES)[])
    .filter((key) => values[key].length === 0)
    .map((key) => ENV_NAMES[key]);
  if (missing.length > 0) {
    throw new CallProviderConfigError(missing);
  }
  if (!isCallEndpoint(endpoint)) {
    throw new CallProviderConfigError(
      [ENV_NAMES.endpoint],
      `${ENV_NAMES.endpoint} must be a ws(s) or http(s) endpoint without credentials`,
    );
  }
  return { endpoint, apiKey, apiSecret };
}

function roomNameFor(sessionId: string): string {
  return `call-${sessionId}`;
}

export class LiveKitCallProvider implements CallProvider {
  readonly providerId = "livekit" as const;
  private readonly config: LiveKitCallConfig;
  private readonly rooms: RoomServiceClient;

  constructor(config: LiveKitCallConfig) {
    const missing: string[] = [];
    if (config.endpoint.trim().length === 0) missing.push(ENV_NAMES.endpoint);
    if (config.apiKey.trim().length === 0) missing.push(ENV_NAMES.apiKey);
    if (config.apiSecret.trim().length === 0) missing.push(ENV_NAMES.apiSecret);
    if (missing.length > 0) {
      throw new CallProviderConfigError(missing);
    }
    if (!isCallEndpoint(config.endpoint.trim())) {
      throw new CallProviderConfigError(
        [ENV_NAMES.endpoint],
        `${ENV_NAMES.endpoint} must be a ws(s) or http(s) endpoint without credentials`,
      );
    }
    this.config = { endpoint: config.endpoint.trim(), apiKey: config.apiKey, apiSecret: config.apiSecret };
    this.rooms = new RoomServiceClient(wsToHttp(this.config.endpoint), this.config.apiKey, this.config.apiSecret);
  }

  async createRoom(input: { readonly sessionId: string; readonly caseId: string }): Promise<{ readonly roomId: string }> {
    const roomId = roomNameFor(input.sessionId);
    await this.rooms.createRoom({
      name: roomId,
      metadata: JSON.stringify({ caseId: input.caseId, sessionId: input.sessionId }),
      emptyTimeout: 300,
      maxParticipants: 4,
    });
    return { roomId };
  }

  async issueJoinToken(input: {
    readonly sessionId: string;
    readonly participantId: string;
    readonly role: CallRole;
  }): Promise<{ readonly token: string; readonly expiresAtISO: string }> {
    const canPublish = input.role !== "observer";
    const access = new AccessToken(this.config.apiKey, this.config.apiSecret, {
      identity: input.participantId,
      ttl: TOKEN_TTL_SECONDS,
    });
    access.addGrant({
      roomJoin: true,
      room: roomNameFor(input.sessionId),
      canPublish,
      canSubscribe: true,
      canPublishData: canPublish,
    });
    return {
      token: await access.toJwt(),
      expiresAtISO: new Date(Date.now() + TOKEN_TTL_SECONDS * 1000).toISOString(),
    };
  }

  async startRecording(_input: {
    readonly sessionId: string;
    readonly consentArtefactId: string;
    readonly consentArtefactDigest: string;
  }): Promise<{ readonly recordingId: string }> {
    throw new RecordingEgressNotConfiguredError();
  }

  async endSession(input: { readonly sessionId: string }): Promise<void> {
    await this.rooms.deleteRoom(roomNameFor(input.sessionId));
  }
}

export function createLiveKitCallProvider(config: LiveKitCallConfig): LiveKitCallProvider {
  return new LiveKitCallProvider(config);
}

/**
 * The one selection point for the call provider. Full env config gives a
 * LiveKit provider; no config gives `null` (call_unavailable fallback);
 * partial config throws by name. Routes must call this rather than read
 * the environment themselves.
 */
export function createCallProviderFromEnv(
  env: Readonly<Record<string, string | undefined>>,
): CallProvider | null {
  const config = resolveLiveKitCallConfig(env);
  return config === null ? null : new LiveKitCallProvider(config);
}
