import { afterEach, describe, expect, it, vi } from "vitest";
import { SanchoAudio } from "./SanchoAudio";
import { SanchoAlarms } from "./SanchoAlarms";
import { SanchoVault } from "./SanchoVault";

function native(plugins: Record<string, Record<string, ReturnType<typeof vi.fn>>>): void {
  vi.stubGlobal("window", { Capacitor: { isNativePlatform: true, getPlatform: () => "android", Plugins: plugins } });
}

afterEach(() => vi.unstubAllGlobals());

describe("unified native bridge", () => {
  it("delegates consented recording and collects bounded native chunks", async () => {
    const audio = {
      startRecording: vi.fn().mockResolvedValue({ sessionId: "session-1", chunkMs: 30_000 }),
      stopRecording: vi.fn().mockResolvedValue({ sessionId: "session-1", segments: [
        { name: "session-1-a.m4a", mime: "audio/mp4", durationMs: 30_000, sizeBytes: 1 },
        { name: "session-1-b.m4a", mime: "audio/mp4", durationMs: 30_000, sizeBytes: 2 },
        { name: "session-1-c.m4a", mime: "audio/mp4", durationMs: 5_000, sizeBytes: 3 },
      ] }),
      readSegment: vi.fn().mockResolvedValueOnce({ base64: btoa("a") }).mockResolvedValueOnce({ base64: btoa("bc") }).mockResolvedValueOnce({ base64: btoa("def") }),
      deleteSession: vi.fn().mockResolvedValue(undefined),
    };
    native({ SanchoAudio: audio });
    await SanchoAudio.startRecording("session-1");
    expect(audio.startRecording).toHaveBeenCalledWith({ sessionId: "session-1", consentConfirmed: true });
    const take = await SanchoAudio.collectRecording(await SanchoAudio.stopRecording("session-1"));
    expect(take.durationMs).toBe(65_000);
    expect(take.segments).toHaveLength(3);
    expect(new TextDecoder().decode(take.bytes)).toBe("abcdef");
    await SanchoAudio.deleteSession("session-1");
    expect(audio.deleteSession).toHaveBeenCalledWith({ sessionId: "session-1" });
  });

  it("schedules only non-PHI alarm metadata", async () => {
    const scheduleReminder = vi.fn().mockResolvedValue({ scheduled: true, exact: true });
    native({ SanchoAlarms: { scheduleReminder } });
    await SanchoAlarms.scheduleReminder("prescription-123", 1_800_000_000_000);
    expect(scheduleReminder).toHaveBeenCalledWith({ id: "prescription-123", dueAtMs: 1_800_000_000_000 });
  });

  it("keeps browser fallbacks clean when Capacitor is absent", async () => {
    vi.stubGlobal("window", {});
    expect(await SanchoAudio.readiness()).toEqual({ foregroundAudio: false, microphone: false, chunkMs: 0 });
    expect(await SanchoAlarms.scheduleReminder("prescription-123", 1_800_000_000_000)).toEqual({ scheduled: false, exact: false, reason: "web_notification_fallback" });
    expect(await SanchoVault.getSecret("case-media")).toBeNull();
    await expect(SanchoVault.putSecret("case-media", new Uint8Array([1]))).resolves.toBeUndefined();
  });
});
