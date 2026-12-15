import { describe, expect, it } from "vitest";
import {
  FakeVoiceAgent,
  FakeVoiceTransport,
  unavailableVoiceAgent,
  unavailableVoiceTransport,
  type VoiceState,
} from "./VoicePort";

describe("VoicePort", () => {
  it("fake transport walks idle -> listening -> ended and notifies", async () => {
    const transport = new FakeVoiceTransport();
    const seen: VoiceState[] = [];
    const off = transport.onStateChange((state) => seen.push(state));
    await transport.connect();
    await transport.disconnect();
    expect(seen).toEqual(["listening", "ended"]);
    expect(transport.state()).toBe("ended");
    off();
    await transport.connect();
    expect(seen).toEqual(["listening", "ended"]);
  });

  it("fake agent emits turns and supports barge-in", async () => {
    const agent = new FakeVoiceAgent();
    const turns: string[] = [];
    agent.onTurn((turn) => turns.push(turn.text));
    await agent.start({ languageTag: "en-IN", instructions: "be brief" });
    agent.emit("patient", "I have a headache");
    agent.emit("agent", "When did it start?");
    await agent.interrupt();
    expect(turns).toEqual(["I have a headache", "When did it start?"]);
    expect(agent.interrupts).toBe(1);
  });

  it("unavailable adapters refuse with typed codes instead of throwing", () => {
    expect(unavailableVoiceTransport.connectResult()).toMatchObject({ ok: false, code: "transport_unavailable" });
    expect(unavailableVoiceAgent.startResult()).toMatchObject({ ok: false, code: "agent_unavailable" });
  });
});
