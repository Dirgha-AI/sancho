import { z } from "zod";
import { IsoInstant, NonEmpty, UuidV4 } from "./case/primitives.js";
import { CaseRecord, CaseStatus, ReportedFact } from "./case/schemas.js";
import { CapabilityTier } from "./language/registry.js";

/*
 * Request and response contracts for the gateway routes in spec 06. The gateway and the web app both parse these
 * schemas. Every object is strict, so an unknown key fails. Each schema is exported as <Name>Schema, and its inferred
 * type as <Name>, following the cross-spec contract in FINAL-PLAN section 5.
 */

/** Every error code the gateway can return. Each code maps to one HTTP status in apps/api. */
export const ErrorCodeSchema = z.enum([
  "unauthenticated",
  "tenant_context_required",
  "tenant_access_denied",
  "invalid_request",
  "not_found",
  "conflict",
  "consent_required",
  "payload_too_large",
  "unsupported_language",
  "incomplete_approval",
  "rate_limited",
  "timeout",
  "provider_error",
  "provider_unconfigured",
  "internal_error",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

/** The one error envelope. `message` is a fixed string and `fields` lists schema paths, never input values. */
export const ErrorBodySchema = z.strictObject({
  error: z.strictObject({
    code: ErrorCodeSchema,
    message: NonEmpty,
    fields: z.array(z.string()).optional(),
  }),
});
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export const HealthResponseSchema = z.strictObject({
  status: z.literal("ok"),
  demoMode: z.boolean(),
  providers: z.strictObject({ configured: z.boolean() }),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const ProviderModeSchema = z.enum(["demo", "gemini", "sarvam", "whisper", "wisprflow"]);
export type ProviderMode = z.infer<typeof ProviderModeSchema>;

export const ProviderRouteSchema = z.enum(["asr", "translate", "tts", "ocr", "extract", "lid"]);

export const CapabilitiesResponseSchema = z.strictObject({
  providerMode: ProviderModeSchema,
  configured: z.boolean(),
  supportedLanguages: z.array(
    z.strictObject({
      bcp47: NonEmpty,
      tier: CapabilityTier,
      capabilities: z.array(ProviderRouteSchema).min(1),
    }),
  ),
});
export type CapabilitiesResponse = z.infer<typeof CapabilitiesResponseSchema>;

/** Standard base64 with padding. Its length must be a multiple of four. */
const Base64Text = z
  .string()
  .regex(/^[A-Za-z0-9+/]+={0,2}$/, "must be base64")
  .refine((value) => value.length % 4 === 0, "must be padded base64");

/** A fixture name for demo mode. Synthetic test data only. */
const FixtureId = z.string().regex(/^[a-z0-9-]{1,64}$/, "must be a fixture ID");

/** The provenance returned with every provider call. It holds no input or output content. */
export const ProvenanceSchema = z.strictObject({
  provider: NonEmpty,
  model: NonEmpty,
  language: NonEmpty,
  consentId: UuidV4,
  timestamp: IsoInstant,
  retentionNote: NonEmpty,
});
export type Provenance = z.infer<typeof ProvenanceSchema>;

/** Fields every provider request carries. `consentId` must name a granted cloud-processing consent on a stored case. */
const ProviderRequestBase = {
  consentId: UuidV4,
  languageTag: NonEmpty,
  caseId: UuidV4.optional(),
  fixtureId: FixtureId.optional(),
};

/**
 * A request for a real-time voice room. Both consent ids must already name granted records on the stored case:
 * the room token is never issued before the microphone and cloud-processing choices are on record.
 */
export const VoiceSessionRequestSchema = z.strictObject({
  caseId: UuidV4,
  languageTag: NonEmpty,
  consentId: UuidV4,
  microphoneConsentId: UuidV4,
});
export type VoiceSessionRequest = z.infer<typeof VoiceSessionRequestSchema>;

/** Which lane will answer. `local-scripted` needs no key and no network. */
export const VoiceModel = z.enum(["gemini-live", "local-scripted"]);
export type VoiceModel = z.infer<typeof VoiceModel>;

export const VoiceSessionResponseSchema = z.strictObject({
  url: NonEmpty,
  token: NonEmpty,
  room: NonEmpty,
  expiresAtISO: IsoInstant,
  model: VoiceModel,
});
export type VoiceSessionResponse = z.infer<typeof VoiceSessionResponseSchema>;

export const VoiceStatusResponseSchema = z.strictObject({
  available: z.boolean(),
  model: VoiceModel.nullable(),
  reason: z.enum(["ready", "unconfigured"]),
});
export type VoiceStatusResponse = z.infer<typeof VoiceStatusResponseSchema>;

export const AsrRequestSchema = z.strictObject({ ...ProviderRequestBase, audioBase64: Base64Text });
export type AsrRequest = z.infer<typeof AsrRequestSchema>;

export const LidRequestSchema = z.strictObject({ ...ProviderRequestBase, audioBase64: Base64Text });
export type LidRequest = z.infer<typeof LidRequestSchema>;

export const TranslateRequestSchema = z.strictObject({
  ...ProviderRequestBase,
  text: NonEmpty,
  targetTag: NonEmpty,
});
export type TranslateRequest = z.infer<typeof TranslateRequestSchema>;

export const TtsRequestSchema = z.strictObject({
  ...ProviderRequestBase,
  text: NonEmpty,
  voice: z.enum(["agent", "kamala"]).optional(),
});
export type TtsRequest = z.infer<typeof TtsRequestSchema>;

export const OcrRequestSchema = z.strictObject({ ...ProviderRequestBase, imageBase64: Base64Text });
export type OcrRequest = z.infer<typeof OcrRequestSchema>;

/**
 * `answerId` links patient-sourced facts to the answer the transcript came from (amendment A2).
 * `sourceMessageId` + the segment range link them to the exact source message/segment (X6), when known.
 */
export const ExtractRequestSchema = z
  .strictObject({
    ...ProviderRequestBase,
    transcript: NonEmpty,
    answerId: UuidV4.optional(),
    sourceMessageId: NonEmpty.optional(),
    segmentStartMs: z.int().min(0).optional(),
    segmentEndMs: z.int().min(0).optional(),
  })
  .superRefine((request, context) => {
    if (
      request.segmentStartMs !== undefined &&
      request.segmentEndMs !== undefined &&
      request.segmentEndMs <= request.segmentStartMs
    ) {
      context.addIssue({ code: "custom", message: "segment range must not be empty", path: ["segmentEndMs"] });
    }
  });
export type ExtractRequest = z.infer<typeof ExtractRequestSchema>;

/** Wraps a route result with its provenance. */
function providerResponse<Result extends z.ZodType>(result: Result) {
  return z.strictObject({ result, provenance: ProvenanceSchema });
}

/**
 * One ASR segment (X10). `confidence` is the provider's per-segment score in [0, 1], or `null` when the provider
 * emits none (honest absence, never invented). Timing is integer milliseconds when the provider reports it.
 */
export const AsrSegmentSchema = z
  .strictObject({
    text: z.string(),
    startMs: z.int().min(0).optional(),
    endMs: z.int().min(0).optional(),
    confidence: z.number().min(0).max(1).nullable(),
    languageTag: NonEmpty.optional(),
  })
  .superRefine((segment, context) => {
    if (segment.startMs !== undefined && segment.endMs !== undefined && segment.endMs <= segment.startMs) {
      context.addIssue({ code: "custom", message: "segment range must not be empty", path: ["endMs"] });
    }
  });
export type AsrSegment = z.infer<typeof AsrSegmentSchema>;

/**
 * Batch ASR result (X10). `transcript` is unchanged from the pre-X10 shape. The additive fields appear only when
 * the answering provider supplied them: aggregate `confidence` (the worst segment score, or the provider's own
 * utterance score), the detected `languageTag`, and per-segment detail. Absent fields mean the provider gave
 * none — readers must treat absence as unknown confidence, not as high confidence.
 */
export const AsrResponseSchema = providerResponse(
  z.strictObject({
    transcript: z.string(),
    confidence: z.number().min(0).max(1).nullable().optional(),
    languageTag: NonEmpty.optional(),
    segments: z.array(AsrSegmentSchema).optional(),
  }),
);
export const LidResponseSchema = providerResponse(z.strictObject({ languageTag: NonEmpty }));
export const TranslateResponseSchema = providerResponse(z.strictObject({ text: z.string() }));
export const TtsResponseSchema = providerResponse(z.strictObject({ audioBase64: Base64Text }));
export const OcrResponseSchema = providerResponse(z.strictObject({ candidates: z.array(z.string()) }));
export const ExtractResponseSchema = providerResponse(
  z.strictObject({
    facts: z.array(ReportedFact),
    meta: z.strictObject({ received: z.int().min(0), dropped: z.int().min(0) }),
  }),
);

/**
 * Chat consultation request. Messages are the conversation history. languageTag is the patient's language.
 * `asrConfidence` (X10) is the aggregate ASR confidence of the latest voice-origin message, as reported by the
 * client from the server ASR result it received: absent = typed input (today's behaviour), `null` = voice input
 * whose provider gave no confidence, a number = that ASR score. The server uses it tightening-only (see the
 * chat guard in apps/api): a low or missing value can only abstain further, never loosen a decision.
 */
export const ChatRequestSchema = z.strictObject({
  ...ProviderRequestBase,
  messages: z.array(
    z.strictObject({ role: z.enum(["user", "assistant"]), content: NonEmpty })
  ).min(1),
  temperature: z.number().min(0).max(2).optional(),
  maxTokens: z.number().int().min(1).max(4096).optional(),
  asrConfidence: z.number().min(0).max(1).nullable().optional(),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

/**
 * Chat result. `guard` is an additive optional label (E4-T1 PR1): the guardrail decision that governed a
 * live-mode send. It is absent in demo mode and on unguarded paths, so existing readers are unaffected.
 */
export const ChatResponseSchema = providerResponse(
  z.strictObject({
    text: z.string(),
    guard: z
      .strictObject({
        decision: z.enum(["allow", "clamp", "clinician_review", "refuse"]),
        reasons: z.array(z.string()),
      })
      .optional(),
  }),
);
export type ChatResponse = z.infer<typeof ChatResponseSchema>;

/** Save a completed consultation transcript to a case. Messages are the full conversation history. */
export const ConsultationSaveSchema = z.strictObject({
  caseId: UuidV4,
  messages: z.array(
    z.strictObject({ role: z.enum(["user", "assistant", "system"]), content: NonEmpty })
  ).min(1),
  languageTag: NonEmpty,
});
export type ConsultationSave = z.infer<typeof ConsultationSaveSchema>;

export const ConsultationSaveResponseSchema = z.strictObject({
  ok: z.literal(true),
  caseId: UuidV4,
  messageCount: z.number().int().nonnegative(),
});
export type ConsultationSaveResponse = z.infer<typeof ConsultationSaveResponseSchema>;

/** The body of `GET /v1/cases`. `status` and `cursor` are the only query keys. */
export const CaseListQuerySchema = z.strictObject({
  status: CaseStatus.optional(),
  cursor: UuidV4.optional(),
});
export type CaseListQuery = z.infer<typeof CaseListQuerySchema>;

export const CaseListResponseSchema = z.strictObject({
  items: z.array(CaseRecord),
  nextCursor: UuidV4.optional(),
});
export type CaseListResponse = z.infer<typeof CaseListResponseSchema>;

/** The body of `POST /v1/cases/:id/approve`. The prescription fields are checked by core's approval function. */
export const ApproveRequestSchema = z.strictObject({
  prescription: z.record(z.string(), z.unknown()),
});
export type ApproveRequest = z.infer<typeof ApproveRequestSchema>;
