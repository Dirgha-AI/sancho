import { base64ToBytes, invokeNative, isNativeAndroid } from "./bridge";
import { combineSegments, type TakeSegment } from "../intake/recorder";

export interface NativeAudioSegment {
  readonly name: string;
  readonly mime: string;
  readonly durationMs: number;
  readonly sizeBytes: number;
}

export interface NativeRecording {
  readonly sessionId: string;
  readonly segments: readonly NativeAudioSegment[];
}

export interface NativeAudioReadiness {
  readonly foregroundAudio: boolean;
  readonly microphone: boolean;
  readonly chunkMs: number;
}

export const SanchoAudio = {
  isNative: isNativeAndroid,
  async startRecording(sessionId: string): Promise<{ readonly sessionId: string; readonly chunkMs: number }> {
    return invokeNative("SanchoAudio", "startRecording", { sessionId, consentConfirmed: true });
  },
  async stopRecording(sessionId: string): Promise<NativeRecording> {
    return invokeNative("SanchoAudio", "stopRecording", { sessionId });
  },
  async listSegments(sessionId: string): Promise<NativeRecording> {
    return invokeNative("SanchoAudio", "listSegments", { sessionId });
  },
  async readSegment(sessionId: string, name: string): Promise<Uint8Array> {
    const result = await invokeNative<{ readonly base64: string }>("SanchoAudio", "readSegment", { sessionId, name });
    return base64ToBytes(result.base64);
  },
  async collectRecording(recording: NativeRecording): Promise<{ readonly bytes: Uint8Array; readonly mime: string; readonly durationMs: number; readonly segments: readonly TakeSegment[] }> {
    const segments: TakeSegment[] = [];
    for (const [index, segment] of recording.segments.entries()) {
      segments.push({ index, bytes: await this.readSegment(recording.sessionId, segment.name), mime: segment.mime, durationMs: segment.durationMs });
    }
    if (segments.length === 0) throw new Error("native_recording_empty");
    return { ...combineSegments(segments, segments[0]?.mime ?? "audio/mp4"), durationMs: segments.reduce((total, segment) => total + segment.durationMs, 0) };
  },
  async deleteSession(sessionId: string): Promise<void> {
    if (!isNativeAndroid()) return;
    await invokeNative("SanchoAudio", "deleteSession", { sessionId });
  },
  async deleteAllSessions(): Promise<void> {
    if (!isNativeAndroid()) return;
    await invokeNative("SanchoAudio", "deleteAllSessions");
  },
  async readiness(): Promise<NativeAudioReadiness> {
    if (!isNativeAndroid()) return { foregroundAudio: false, microphone: false, chunkMs: 0 };
    return invokeNative("SanchoAudio", "readiness");
  },
};
