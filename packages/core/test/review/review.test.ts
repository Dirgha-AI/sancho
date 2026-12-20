import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  BUNDLED_RED_FLAG_PACK_ID,
  bundledRedFlagPack,
  canonicalJson,
  ClinicianReviewRecordSchema,
  evaluateRedFlags,
  loadClinicianReviewRecord,
  loadRedFlagPack,
  packReviewState,
  redFlagPackDigest,
  redFlagPackReviewForLocale,
  resolveReviewState,
  reviewRecordSigningPayload,
  reviewedRedFlagLocales,
  sha256Hex,
  type ClinicianReviewRecord,
} from "../../src/index.js";

const SIG_HEX = "a".repeat(128);

function record(overrides: Partial<ClinicianReviewRecord> = {}): ClinicianReviewRecord {
  return ClinicianReviewRecordSchema.parse({
    schemaVersion: 1,
    id: "review-en-001",
    packId: BUNDLED_RED_FLAG_PACK_ID,
    packKind: "red_flags",
    locale: "en",
    packHash: redFlagPackDigest(bundledRedFlagPack),
    reviewer: { id: "clinician-synthetic-1", role: "native_speaker_clinician" },
    reviewedOn: "2026-12-19",
    decision: "approved",
    notes: "Synthetic review record for tests only.",
    signature: {
      algorithm: "Ed25519",
      keyId: "synthetic-review-key-1",
      publicKeyPem: "-----BEGIN PUBLIC KEY-----\nSYNTHETIC\n-----END PUBLIC KEY-----",
      signatureHex: SIG_HEX,
    },
    ...overrides,
  });
}

const verifier = (value: ClinicianReviewRecord): boolean => value.signature.keyId === "synthetic-review-key-1";

describe("review hashing and canonical payload", () => {
  it("sha256Hex matches Node crypto across empty, ASCII and Unicode input", () => {
    for (const input of ["", "abc", "सीने में दर्द", "synthetic\nrecord"]) {
      expect(sha256Hex(input)).toBe(createHash("sha256").update(input, "utf8").digest("hex"));
    }
  });

  it("canonicalJson sorts keys and drops undefined properties", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, undefined] } })).toBe('{"a":{"c":[3,null],"d":2},"b":1}');
  });

  it("contentPackDigest is deterministic and changes with content", () => {
    expect(redFlagPackDigest(bundledRedFlagPack)).toBe(redFlagPackDigest(bundledRedFlagPack));
    expect(redFlagPackDigest(bundledRedFlagPack)).toMatch(/^[0-9a-f]{64}$/);
    const changed = loadRedFlagPack({
      ...bundledRedFlagPack,
      phrases: bundledRedFlagPack.phrases.map((list, index) =>
        index === 0 ? { ...list, phrases: [...list.phrases, "synthetic extra phrase"] } : list,
      ),
    });
    expect(redFlagPackDigest(changed)).not.toBe(redFlagPackDigest(bundledRedFlagPack));
  });

  it("signing payload omits the signature field and is stable", () => {
    const unsigned = record();
    const signed = record();
    expect(reviewRecordSigningPayload(signed)).toBe(reviewRecordSigningPayload(unsigned));
    expect(reviewRecordSigningPayload(signed)).not.toContain("signatureHex");
  });
});

describe("clinician review record schema", () => {
  it("parses a complete signed record with reviewer role, date, locale, pack id/hash and signature fields", () => {
    const parsed = loadClinicianReviewRecord(record());
    expect(parsed.reviewer.role).toBe("native_speaker_clinician");
    expect(parsed.reviewedOn).toBe("2026-12-19");
    expect(parsed.locale).toBe("en");
    expect(parsed.packHash).toHaveLength(64);
    expect(parsed.signature.algorithm).toBe("Ed25519");
  });

  it("rejects missing signature, bad role, non-canonical locale, bad date and bad hash", () => {
    const base = record();
    const { signature: _sig, ...unsigned } = base;
    expect(ClinicianReviewRecordSchema.safeParse(unsigned).success).toBe(false);
    expect(ClinicianReviewRecordSchema.safeParse({ ...base, reviewer: { id: "x", role: "patient" } }).success).toBe(false);
    expect(ClinicianReviewRecordSchema.safeParse({ ...base, locale: "EN_in" }).success).toBe(false);
    expect(ClinicianReviewRecordSchema.safeParse({ ...base, reviewedOn: "2026-02-30" }).success).toBe(false);
    expect(ClinicianReviewRecordSchema.safeParse({ ...base, packHash: "not-a-hash" }).success).toBe(false);
    expect(
      ClinicianReviewRecordSchema.safeParse({ ...base, signature: { ...base.signature, signatureHex: "zz" } }).success,
    ).toBe(false);
  });

  it("loadClinicianReviewRecord throws a fixed message that never echoes input", () => {
    let caught: unknown;
    try {
      loadClinicianReviewRecord({ ...record(), notes: "SYNTHETIC-SECRET-MARKER", packHash: "bad" });
    } catch (error) {
      caught = error;
    }
    expect((caught as Error).message).toBe("Clinician review record failed validation");
    expect((caught as Error).message).not.toContain("SYNTHETIC-SECRET-MARKER");
  });

  it("accepts all four pack kinds and all three decisions", () => {
    for (const packKind of ["red_flags", "consent", "medicine", "tts"] as const) {
      for (const decision of ["approved", "changes_requested", "rejected"] as const) {
        expect(ClinicianReviewRecordSchema.safeParse(record({ packKind, decision })).success).toBe(true);
      }
    }
  });
});

describe("review-state resolution", () => {
  const target = {
    packKind: "red_flags" as const,
    packId: BUNDLED_RED_FLAG_PACK_ID,
    locale: "en",
    packHash: redFlagPackDigest(bundledRedFlagPack),
  };

  it("is pending with no records", () => {
    expect(resolveReviewState([], target, verifier)).toEqual({ status: "pending" });
  });

  it("is approved only for a valid signed matching record", () => {
    expect(resolveReviewState([record()], target, verifier)).toEqual({
      status: "approved",
      recordId: "review-en-001",
    });
  });

  it("is invalid when the signature does not verify or the verifier throws", () => {
    expect(resolveReviewState([record()], target, () => false).status).toBe("invalid");
    expect(
      resolveReviewState([record()], target, () => {
        throw new Error("synthetic verifier failure");
      }).status,
    ).toBe("invalid");
    expect(resolveReviewState([record({ signature: { ...record().signature, keyId: "other-key" } })], target, verifier).status).toBe(
      "invalid",
    );
  });

  it("is stale when only a signed record for different content exists", () => {
    expect(resolveReviewState([record({ packHash: "0".repeat(64) })], target, verifier).status).toBe("stale");
  });

  it("is rejected for changes_requested or rejected decisions", () => {
    expect(resolveReviewState([record({ decision: "changes_requested" })], target, verifier).status).toBe("rejected");
    expect(resolveReviewState([record({ decision: "rejected" })], target, verifier).status).toBe("rejected");
  });

  it("ignores records for other locales, pack ids or kinds", () => {
    expect(resolveReviewState([record({ locale: "hi" })], target, verifier).status).toBe("pending");
    expect(resolveReviewState([record({ packId: "other.pack" })], target, verifier).status).toBe("pending");
    expect(resolveReviewState([record({ packKind: "consent" })], target, verifier).status).toBe("pending");
  });

  it("latest signed record wins by reviewedOn", () => {
    const older = record({ id: "old", reviewedOn: "2026-12-01", decision: "rejected" });
    const newer = record({ id: "new", reviewedOn: "2026-12-19", decision: "approved" });
    expect(resolveReviewState([newer, older], target, verifier)).toEqual({ status: "approved", recordId: "new" });
    expect(resolveReviewState([older, newer], target, verifier)).toEqual({ status: "approved", recordId: "new" });
    const newerRejected = record({ id: "new-rejected", reviewedOn: "2026-12-20", decision: "rejected" });
    expect(resolveReviewState([newer, newerRejected], target, verifier)).toEqual({
      status: "rejected",
      recordId: "new-rejected",
    });
  });
});

describe("generic pack sign-off state for consent/medicine/TTS", () => {
  it("enables only the approved kind/locale/hash and keeps other kinds pending", () => {
    const hash = "c".repeat(64);
    const consentApproval = record({
      id: "review-consent-hi",
      packKind: "consent",
      packId: "sancho.consent.hi",
      locale: "hi",
      packHash: hash,
    });
    expect(packReviewState("consent", "sancho.consent.hi", "hi", hash, [consentApproval], verifier)).toEqual({
      status: "approved",
      recordId: "review-consent-hi",
    });
    expect(packReviewState("medicine", "sancho.consent.hi", "hi", hash, [consentApproval], verifier).status).toBe(
      "pending",
    );
    expect(packReviewState("tts", "sancho.consent.hi", "hi", hash, [consentApproval], verifier).status).toBe(
      "pending",
    );
  });
});

describe("sign-off gates red-flag phrase matching", () => {
  it("machine_draft bundled pack stays non-matching and never clears to negative", () => {
    expect(redFlagPackReviewForLocale(bundledRedFlagPack, "en", [], { verifySignature: verifier })).toBe("machine_draft");
    const result = evaluateRedFlags({
      language: "en",
      transcript: "I have chest pain",
      answers: { q_breathing: "no", q_chest_pain: "no" },
      pack: bundledRedFlagPack,
      reviewedLocales: [],
    });
    expect(result.state).toBe("unclear");
  });

  it("a signed-off locale enables phrase matching and negative_by_explicit_answer", () => {
    const records = [record()];
    const locales = reviewedRedFlagLocales(bundledRedFlagPack, records, { verifySignature: verifier });
    expect(locales).toEqual(["en"]);
    const triggered = evaluateRedFlags({
      language: "en",
      transcript: "I have chest pain",
      answers: {},
      pack: bundledRedFlagPack,
      reviewedLocales: locales,
    });
    expect(triggered.state).toBe("triggered");
    const negative = evaluateRedFlags({
      language: "en",
      answers: { q_breathing: "no", q_chest_pain: "no" },
      pack: bundledRedFlagPack,
      reviewedLocales: locales,
    });
    expect(negative.state).toBe("negative_by_explicit_answer");
  });

  it("sign-off is scoped to locale: English phrase does not match a Hindi transcript unless English is signed off", () => {
    const records = [record({ id: "review-hi", locale: "hi" })];
    const locales = reviewedRedFlagLocales(bundledRedFlagPack, records, { verifySignature: verifier });
    expect(locales).toEqual(["hi"]);
    const withoutEnglish = evaluateRedFlags({
      language: "hi",
      transcript: "मुझे chest pain हो रहा है",
      answers: {},
      pack: bundledRedFlagPack,
      reviewedLocales: locales,
    });
    expect(withoutEnglish.state).toBe("unclear");
    const withEnglish = evaluateRedFlags({
      language: "hi",
      transcript: "मुझे chest pain हो रहा है",
      answers: {},
      pack: bundledRedFlagPack,
      reviewedLocales: [...locales, "en"],
    });
    expect(withEnglish.state).toBe("triggered");
  });

  it("invalid signature, stale hash or rejected decision never enables matching", () => {
    for (const records of [
      [record()],
      [record({ packHash: "0".repeat(64) })],
      [record({ decision: "rejected" })],
    ]) {
      const verify = records[0]?.decision === "approved" && records[0]?.packHash === redFlagPackDigest(bundledRedFlagPack)
        ? () => false
        : verifier;
      expect(reviewedRedFlagLocales(bundledRedFlagPack, records, { verifySignature: verify })).toEqual([]);
    }
  });

  it("a pack claiming reviewed still fails closed when the sign-off gate is empty", () => {
    const claimedReviewed = loadRedFlagPack({
      questions: bundledRedFlagPack.questions.map((question) => ({ ...question, review: "reviewed" })),
      phrases: bundledRedFlagPack.phrases.map((list) => ({ ...list, review: "reviewed" })),
    });
    const result = evaluateRedFlags({
      language: "en",
      transcript: "chest pain",
      answers: {},
      pack: claimedReviewed,
      reviewedLocales: [],
    });
    expect(result.state).toBe("unclear");
  });
});
