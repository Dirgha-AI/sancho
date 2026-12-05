import type { CallRole, RecordingState } from "./session.js";
import { CallSession } from "./session.js";

/**
 * The call provider port. The rest of the system speaks only this
 * interface; a concrete transport (today the LiveKit adapter in apps/api,
 * held behind its own module) is a swap decision, not an API shape that
 * leaks into session logic. Implementations create rooms, issue join
 * tokens, start recording under a bound consent reference, and end rooms.
 * They never decide consent, screening, or who may sign.
 */
export interface CallProvider {
  readonly providerId: string;
  createRoom(input: { readonly sessionId: string; readonly caseId: string }): Promise<{ readonly roomId: string }>;
  issueJoinToken(input: {
    readonly sessionId: string;
    readonly participantId: string;
    readonly role: CallRole;
  }): Promise<{ readonly token: string; readonly expiresAtISO: string }>;
  startRecording(input: {
    readonly sessionId: string;
    readonly consentArtefactId: string;
    readonly consentArtefactDigest: string;
  }): Promise<{ readonly recordingId: string }>;
  endSession(input: { readonly sessionId: string }): Promise<void>;
}

export interface StartCallWithProviderInput {
  readonly session: CallSession;
  readonly provider: CallProvider;
  readonly actorId: string;
  readonly atISO: string;
  readonly requestRecording: boolean;
}

export interface StartCallWithProviderResult {
  /** `started` when the provider room exists, otherwise the named fallback state. */
  readonly state: "started" | string;
  readonly recordingState: RecordingState;
  readonly fallbackReason: string | null;
  readonly roomId: string | null;
}

function errorReason(error: unknown): string {
  return error instanceof Error && error.message.trim().length > 0 ? error.message.trim() : "provider_error";
}

/**
 * Starts a call through a provider under the deterministic session's
 * rules. The session decides first (consent gate included); the provider
 * is then asked for a room and, only when the session entered the
 * `recording` state, to start recording under the bound artefact
 * reference. Any provider failure degrades the session to the named
 * `call_unavailable: <reason>` fallback state instead of failing the
 * intake, which continues on the tap/voice path.
 */
export async function startCallWithProvider(
  input: StartCallWithProviderInput,
): Promise<StartCallWithProviderResult> {
  const record = input.session.snapshot();
  let roomId: string;
  try {
    roomId = (await input.provider.createRoom({ sessionId: record.sessionId, caseId: record.caseId })).roomId;
  } catch (error) {
    const fallbackReason = input.session.markFallback({ reason: errorReason(error), atISO: input.atISO });
    return { state: fallbackReason, recordingState: "not_recorded", fallbackReason, roomId: null };
  }
  const started = input.session.start({
    atISO: input.atISO,
    actorId: input.actorId,
    requestRecording: input.requestRecording,
  });
  if (started.recordingState === "recording") {
    const consentRef = input.session.snapshot().consentRef;
    if (consentRef === null) {
      const fallbackReason = input.session.markFallback({ reason: "consent_required", atISO: input.atISO });
      return { state: fallbackReason, recordingState: "not_recorded", fallbackReason, roomId };
    }
    try {
      await input.provider.startRecording({
        sessionId: record.sessionId,
        consentArtefactId: consentRef.artefactId,
        consentArtefactDigest: consentRef.digest,
      });
    } catch (error) {
      const fallbackReason = input.session.markFallback({ reason: errorReason(error), atISO: input.atISO });
      return { state: fallbackReason, recordingState: "not_recorded", fallbackReason, roomId };
    }
  }
  return { state: "started", recordingState: started.recordingState, fallbackReason: null, roomId };
}

/**
 * In-memory call provider for contract tests and demo mode. It records
 * every call so tests can assert the consent gate held at the provider
 * boundary, and it can be told to fail room creation to exercise the
 * low-bandwidth fallback. It performs no I/O.
 */
export class FakeCallProvider implements CallProvider {
  readonly providerId = "fake-call-provider" as const;
  readonly rooms = new Map<string, { readonly sessionId: string; readonly caseId: string }>();
  readonly recordingStarts: readonly {
    readonly sessionId: string;
    readonly consentArtefactId: string;
    readonly consentArtefactDigest: string;
  }[] = [];
  private readonly failCreateRoom: boolean;
  private readonly failMessage: string;
  private recordingStartsMutable: {
    sessionId: string;
    consentArtefactId: string;
    consentArtefactDigest: string;
  }[] = [];

  constructor(options: { readonly failCreateRoom?: boolean; readonly failMessage?: string } = {}) {
    this.failCreateRoom = options.failCreateRoom ?? false;
    this.failMessage = options.failMessage ?? "synthetic provider failure";
    this.recordingStarts = this.recordingStartsMutable;
  }

  async createRoom(input: {
    readonly sessionId: string;
    readonly caseId: string;
  }): Promise<{ readonly roomId: string }> {
    if (this.failCreateRoom) {
      throw new Error(this.failMessage);
    }
    const roomId = `fake-room-${input.sessionId}`;
    this.rooms.set(roomId, { sessionId: input.sessionId, caseId: input.caseId });
    return { roomId };
  }

  async issueJoinToken(input: {
    readonly sessionId: string;
    readonly participantId: string;
    readonly role: CallRole;
  }): Promise<{ readonly token: string; readonly expiresAtISO: string }> {
    if (!this.rooms.has(`fake-room-${input.sessionId}`)) {
      throw new Error("synthetic unknown room");
    }
    return {
      token: `fake-token-${input.participantId}-${input.role}`,
      expiresAtISO: "2026-12-05T12:10:00.000Z",
    };
  }

  async startRecording(input: {
    readonly sessionId: string;
    readonly consentArtefactId: string;
    readonly consentArtefactDigest: string;
  }): Promise<{ readonly recordingId: string }> {
    this.recordingStartsMutable.push({ ...input });
    return { recordingId: `fake-recording-${input.sessionId}` };
  }

  async endSession(input: { readonly sessionId: string }): Promise<void> {
    this.rooms.delete(`fake-room-${input.sessionId}`);
  }
}
