import { describe, expect, it } from "vitest";
import { reduceApproveMirror, type ApproveMirrorState } from "./approveMirror";
import {
  confirmEventFromText,
  intentEventFromText,
  transcribeFinal,
  type VoiceIntentProvider,
} from "./voiceIntent";

/** Scripted ASR double: results are consumed one per transcribeOnce call. */
class FakeVoiceIntentProvider implements VoiceIntentProvider {
  calls = 0;
  constructor(private readonly results: readonly { text: string; final: boolean }[]) {}

  async transcribeOnce(): Promise<{ text: string; final: boolean }> {
    const result = this.results[this.calls] ?? { text: "", final: true };
    this.calls += 1;
    return result;
  }
}

const T0 = 1_700_000_000_000;

describe("voice intent prep (fake provider, no real ASR)", () => {
  it("non-final transcripts are ignored; a final transcript drives intentSpoken", async () => {
    const provider = new FakeVoiceIntentProvider([
      { text: "Approve reminder tomorrow", final: false },
      { text: "  Approve reminder tomorrow morning for Kamla  ", final: true },
    ]);
    let state: ApproveMirrorState = { status: "idle" };

    const partial = await transcribeFinal(provider);
    expect(partial).toBeNull();
    // Nothing was dispatched, so the machine is untouched.
    expect(state.status).toBe("idle");

    const finalText = await transcribeFinal(provider);
    expect(finalText).toBe("Approve reminder tomorrow morning for Kamla");
    const event = intentEventFromText(finalText!, { caseId: "case-1", caseVersion: "v1" }, T0);
    expect(event).not.toBeNull();
    state = reduceApproveMirror(state, event!).state;
    expect(state).toMatchObject({ status: "mirroring", intent: { actionLabel: "Approve reminder tomorrow morning for Kamla" } });
  });

  it("empty final transcript yields no intent", async () => {
    const provider = new FakeVoiceIntentProvider([{ text: "   ", final: true }]);
    expect(await transcribeFinal(provider)).toBeNull();
    expect(intentEventFromText("", { caseId: "c", caseVersion: "v1" }, T0)).toBeNull();
    expect(intentEventFromText("   ", { caseId: "c", caseVersion: "v1" }, T0)).toBeNull();
  });

  it("mirrored machine confirms from a final voice transcript, via voice", async () => {
    let state: ApproveMirrorState = { status: "idle" };
    const intent = intentEventFromText("Approve reminder tomorrow morning for Kamla", { caseId: "case-1", caseVersion: "v1" }, T0)!;
    state = reduceApproveMirror(state, intent).state;
    state = reduceApproveMirror(state, { type: "mirrorCompleted", path: "played", nowMs: T0 + 1_000 }).state;

    const provider = new FakeVoiceIntentProvider([{ text: "Confirm approval", final: true }]);
    const heard = await transcribeFinal(provider);
    const confirm = confirmEventFromText(heard!, T0 + 2_000);
    expect(confirm).toMatchObject({ type: "confirm", via: "voice" });
    const result = reduceApproveMirror(state, confirm!);
    expect(result.effect).toBe("confirmed");
    expect(result.state).toMatchObject({ status: "confirmed", via: "voice", mirrorPath: "played" });
  });

  it("non-confirm final text produces no confirm event", () => {
    expect(confirmEventFromText("Tell me about reminders", T0)).toBeNull();
    expect(confirmEventFromText("", T0)).toBeNull();
    expect(confirmEventFromText("confirm approval please", T0)).toBeNull();
  });
});
