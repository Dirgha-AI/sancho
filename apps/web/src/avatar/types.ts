export const MASCOT_STATES = ["idle", "listening", "thinking", "speaking", "offline"] as const;
export type MascotState = (typeof MASCOT_STATES)[number];

export const VISEMES = ["rest", "open", "wide", "round", "narrow", "closed"] as const;
export type Viseme = (typeof VISEMES)[number];
export type MouthSource = "headaudio" | "amplitude" | "none";

export interface MascotProps {
  readonly state: MascotState;
  readonly audio: HTMLMediaElement | null;
}

export interface MouthDriver {
  readonly source: MouthSource;
  current(): Viseme;
  subscribe(listener: (viseme: Viseme) => void): () => void;
  dispose(): void;
}
