import { describe, expect, it } from "vitest";
import { deriveThreadTitle, loadThreads, saveThreads, seedThreads } from "./threads";

describe("chat thread history store", () => {
  it("seeds realistic patient-clinic history threads in EN and HI", () => {
    const threads = seedThreads(false);
    expect(threads.length).toBeGreaterThanOrEqual(3);
    expect(threads[1]?.savedForClinician).toBe(true);
    expect(threads[1]?.titleEn).toContain("Kamla Devi");
  });

  it("persists and reloads custom threads from storage", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v); },
    } as unknown as Storage;

    const custom = [
      ...seedThreads(true),
      {
        id: "thread-bp",
        titleEn: "BP check",
        titleHi: "बीपी जाँच",
        dateLabelEn: "Today",
        dateLabelHi: "आज",
        messages: [{ role: "user" as const, content: "BP tablet check", timestamp: "09:00 AM" }],
      },
    ];
    saveThreads(storage, custom);
    const loaded = loadThreads(storage, true);
    expect(loaded).toHaveLength(4);
    expect(loaded[3]?.id).toBe("thread-bp");
  });

  it("derives concise single-line thread titles from first user message", () => {
    const title = deriveThreadTitle(
      [{ role: "user", content: "Kal raat se chakkar aa raha hai aur halka bukhar bhi hai", timestamp: "10:00" }],
      "New chat",
    );
    expect(title.length).toBeLessThanOrEqual(36);
    expect(title).toContain("…");
  });
});
