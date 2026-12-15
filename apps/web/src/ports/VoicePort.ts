/**
 * Voice port - the seam that lets a transport (LiveKit today) and an agent
 * loop (Pipecat or LiveKit Agents) be swapped without touching product code.
 * No vendor types, no SDK imports: adapters live outside this file.
 */
export type VoiceState = "idle" | "listening" | "thinking" | "speaking" | "ended";

export interface VoiceSessionConfig {
  readonly languageTag: string;
  readonly instructions: string;
}

export interface VoiceTurn {
  readonly id: string;
  readonly role: "patient" | "agent";
  readonly text: string;
  readonly at: number;
}

export interface VoiceTransport {
  readonly name: string;
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  state(): VoiceState;
  onStateChange(listener: (state: VoiceState) => void): () => void;
}

export interface VoiceAgent {
  readonly name: string;
  start(config: VoiceSessionConfig): Promise<void>;
  stop(): Promise<void>;
  /** Barge-in: stop speaking and yield the floor. */
  interrupt(): Promise<void>;
  onTurn(listener: (turn: VoiceTurn) => void): () => void;
}

export interface VoiceStack {
  readonly transport: VoiceTransport;
  readonly agent: VoiceAgent;
}

export type VoiceRefusalCode = "transport_unavailable" | "agent_unavailable" | "not_connected";

export interface VoiceOk<T> {
  readonly ok: true;
  readonly value: T;
}
export interface VoiceRefusal {
  readonly ok: false;
  readonly code: VoiceRefusalCode;
  readonly message: string;
}
export type VoiceResult<T> = VoiceOk<T> | VoiceRefusal;

export class FakeVoiceTransport implements VoiceTransport {
  readonly name = "fake";
  private current: VoiceState = "idle";
  private readonly listeners = new Set<(state: VoiceState) => void>();

  async connect(): Promise<void> {
    this.set("listening");
  }
  async disconnect(): Promise<void> {
    this.set("ended");
  }
  state(): VoiceState {
    return this.current;
  }
  onStateChange(listener: (state: VoiceState) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private set(next: VoiceState): void {
    this.current = next;
    for (const listener of this.listeners) listener(next);
  }
}

export class FakeVoiceAgent implements VoiceAgent {
  readonly name = "fake";
  readonly turns: VoiceTurn[] = [];
  interrupts = 0;
  private readonly listeners = new Set<(turn: VoiceTurn) => void>();
  private seq = 0;

  start(_config: VoiceSessionConfig): Promise<void> {
    void _config;
    return Promise.resolve();
  }
  stop(): Promise<void> {
    return Promise.resolve();
  }
  interrupt(): Promise<void> {
    this.interrupts += 1;
    return Promise.resolve();
  }
  onTurn(listener: (turn: VoiceTurn) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  emit(role: VoiceTurn["role"], text: string, at = this.seq): void {
    const turn: VoiceTurn = { id: `turn-${this.seq++}`, role, text, at };
    this.turns.push(turn);
    for (const listener of this.listeners) listener(turn);
  }
}

const refuse = (code: VoiceRefusalCode, message: string): VoiceRefusal => ({ ok: false, code, message });

export const unavailableVoiceTransport: VoiceTransport & { connectResult(): VoiceResult<void> } = {
  name: "unavailable",
  async connect(): Promise<void> {},
  async disconnect(): Promise<void> {},
  state: () => "idle",
  onStateChange: () => () => {},
  connectResult: () => refuse("transport_unavailable", "no voice transport is configured"),
};

export const unavailableVoiceAgent: VoiceAgent & { startResult(): VoiceResult<void> } = {
  name: "unavailable",
  async start(): Promise<void> {},
  async stop(): Promise<void> {},
  async interrupt(): Promise<void> {},
  onTurn: () => () => {},
  startResult: () => refuse("agent_unavailable", "no voice agent loop is configured"),
};
