import { describe, expect, it } from "vitest";
import {
  DEFAULT_MIRROR_TTL_MS,
  computeActionPayloadHash,
  makeApprovalIntent,
  reduceApproveMirror,
  type ApproveMirrorState,
} from "./approveMirror";

const T0 = 1_700_000_000_000;
const LABEL = "Approve reminder tomorrow morning for Kamla";

function intentSpoken(nowMs = T0, caseVersion = "v1") {
  return reduceApproveMirror(
    { status: "idle" },
    { type: "intentSpoken", intent: { caseId: "case-1", caseVersion, actionLabel: LABEL }, nowMs },
  );
}

function mirrored(path: "played" | "read" = "played", nowMs = T0 + 1_000): ApproveMirrorState {
  const started = intentSpoken();
  return reduceApproveMirror(started.state, { type: "mirrorCompleted", path, nowMs }).state;
}

describe("ApproveMirror happy paths", () => {
  it("played path: intent -> mirrored -> tap confirm counts as step 2", () => {
    const started = intentSpoken();
    expect(started.effect).toBe("intent_recorded");
    expect(started.state.status).toBe("mirroring");
    const done = mirrored("played");
    expect(done).toMatchObject({ status: "mirrored", mirrorPath: "played" });
    const result = reduceApproveMirror(done, {
      type: "confirm",
      via: "tap",
      nowMs: T0 + 2_000,
      currentCaseVersion: "v1",
    });
    expect(result.effect).toBe("confirmed");
    expect(result.state).toMatchObject({ status: "confirmed", via: "tap", mirrorPath: "played", confirmedAtMs: T0 + 2_000 });
  });

  it("read path is recorded distinctly from played", () => {
    const done = mirrored("read");
    const result = reduceApproveMirror(done, { type: "confirm", via: "voice", nowMs: T0 + 2_000 });
    expect(result.effect).toBe("confirmed");
    expect(result.state).toMatchObject({ status: "confirmed", via: "voice", mirrorPath: "read" });
  });

  it("intent carries the computed payload hash binding case + version + label", () => {
    const intent = makeApprovalIntent({ caseId: "case-1", caseVersion: "v1", actionLabel: LABEL }, T0);
    expect(intent.actionPayloadHash).toBe(computeActionPayloadHash({ caseId: "case-1", caseVersion: "v1", actionLabel: LABEL }));
    expect(intent.createdAtMs).toBe(T0);
    const other = computeActionPayloadHash({ caseId: "case-1", caseVersion: "v1", actionLabel: "Approve something else" });
    expect(other).not.toBe(intent.actionPayloadHash);
  });
});

describe("ApproveMirror guards", () => {
  it("confirm BEFORE mirrored is ignored (typed) in idle and mirroring, state unchanged", () => {
    const idleConfirm = reduceApproveMirror({ status: "idle" }, { type: "confirm", via: "voice", nowMs: T0 });
    expect(idleConfirm).toEqual({ state: { status: "idle" }, effect: "ignored_confirm_before_mirror" });

    const started = intentSpoken();
    const early = reduceApproveMirror(started.state, { type: "confirm", via: "tap", nowMs: T0 + 500 });
    expect(early.effect).toBe("ignored_confirm_before_mirror");
    expect(early.state).toEqual(started.state);
  });

  it("confirm against a changed case version is refused stale", () => {
    const done = mirrored();
    const result = reduceApproveMirror(done, {
      type: "confirm",
      via: "tap",
      nowMs: T0 + 2_000,
      currentCaseVersion: "v2",
    });
    expect(result.effect).toBe("refused_stale_version");
    expect(result.state.status).toBe("abandoned");
  });

  it("confirm with a mismatched payload hash is refused stale", () => {
    const done = mirrored();
    const result = reduceApproveMirror(done, {
      type: "confirm",
      via: "voice",
      nowMs: T0 + 2_000,
      currentActionPayloadHash: "deadbeef",
    });
    expect(result.effect).toBe("refused_stale_payload");
    expect(result.state.status).toBe("abandoned");
  });

  it("expiry: confirm after the TTL expires the intent; at exactly TTL it still confirms", () => {
    const done = mirrored();
    const late = reduceApproveMirror(done, { type: "confirm", via: "tap", nowMs: T0 + DEFAULT_MIRROR_TTL_MS + 1 });
    expect(late.effect).toBe("expired");
    expect(late.state.status).toBe("expired");

    const onTime = reduceApproveMirror(done, { type: "confirm", via: "tap", nowMs: T0 + DEFAULT_MIRROR_TTL_MS });
    expect(onTime.effect).toBe("confirmed");
  });

  it("tick expires a mirroring intent; abandon and reset terminate cleanly", () => {
    const started = intentSpoken();
    const ticked = reduceApproveMirror(started.state, { type: "tick", nowMs: T0 + DEFAULT_MIRROR_TTL_MS + 1 });
    expect(ticked).toMatchObject({ effect: "expired", state: { status: "expired" } });

    const abandoned = reduceApproveMirror(mirrored(), { type: "abandon", nowMs: T0 + 3_000 });
    expect(abandoned).toMatchObject({ effect: "abandoned", state: { status: "abandoned" } });
    expect(reduceApproveMirror(abandoned.state, { type: "reset" })).toEqual({
      state: { status: "idle" },
      effect: "reset",
    });
  });

  it("a fresh intent replaces an in-flight one (re-dictation restarts the mirror)", () => {
    const again = reduceApproveMirror(mirrored(), {
      type: "intentSpoken",
      intent: { caseId: "case-1", caseVersion: "v2", actionLabel: "Approve a different reminder" },
      nowMs: T0 + 5_000,
    });
    expect(again.effect).toBe("intent_recorded");
    expect(again.state).toMatchObject({
      status: "mirroring",
      intent: { caseVersion: "v2", actionLabel: "Approve a different reminder", createdAtMs: T0 + 5_000 },
    });
  });
});
