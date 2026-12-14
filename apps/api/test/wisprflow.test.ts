import { readFileSync, readdirSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createProviders } from "../src/providers/factory.js";
import { ProviderHttpError } from "../src/providers/timeout.js";
import { createWisprFlowAsrProvider, WISPRFLOW_ENDPOINTS } from "../src/providers/wisprflow.js";

const SIGNAL = new AbortController().signal;
const AUDIO = new TextEncoder().encode("SYNTHETIC");
const CONSENT = "c0c0c0c0-0000-4000-8000-000000000001";

interface Captured {
  readonly url: string;
  readonly init: RequestInit;
}

function stubFetch(payload: unknown, status = 200): { fetch: typeof fetch; calls: Captured[] } {
  const calls: Captured[] = [];
  const stub = async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return new Response(JSON.stringify(payload), {
      status,
      headers: { "content-type": "application/json" },
    });
  };
  return { fetch: stub as typeof fetch, calls };
}

describe("wisprflow asr adapter", () => {
  it("sends base64 audio, the ISO 639-1 language and no credentials in the body", async () => {
    const { fetch, calls } = stubFetch({ id: "x", text: "मुझे रोज़ सुबह एक गोली लेनी है।", detected_language: "hi" });
    const provider = createWisprFlowAsrProvider({ apiKey: "synthetic-key", fetch });

    const output = await provider.transcribe({
      audio: AUDIO,
      languageTag: "hi",
      consentId: CONSENT,
      signal: SIGNAL,
    });

    expect(output).toEqual({
      provider: "wisprflow",
      model: WISPRFLOW_ENDPOINTS.model,
      transcript: "मुझे रोज़ सुबह एक गोली लेनी है।",
      languageTag: "hi",
    });
    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe(`${WISPRFLOW_ENDPOINTS.baseUrl}${WISPRFLOW_ENDPOINTS.transcribePath}`);
    expect(new Headers(call.init.headers).get("authorization")).toBe("Bearer synthetic-key");
    expect(call.init.signal).toBe(SIGNAL);

    const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
    expect(body.audio).toBe(Buffer.from(AUDIO).toString("base64"));
    expect(body.language).toEqual(["hi"]);
    expect(body).not.toHaveProperty("apiKey");
    expect(body).not.toHaveProperty("consentId");
  });

  it("drops the script tag so Hinglish is forced to Hindi rather than autodetected", async () => {
    const { fetch, calls } = stubFetch({ text: "seene mein dard ho raha hai" });
    const provider = createWisprFlowAsrProvider({ apiKey: "synthetic-key", fetch });

    await provider.transcribe({
      audio: AUDIO,
      languageTag: "hi-Latn",
      consentId: CONSENT,
      signal: SIGNAL,
    });

    const body = JSON.parse(String(calls[0]!.init.body)) as { language: string[] };
    expect(body.language).toEqual(["hi"]);
  });

  it("uses an override endpoint only when it is configured", async () => {
    const { fetch, calls } = stubFetch({ text: "ok" });
    const provider = createWisprFlowAsrProvider({
      apiKey: "synthetic-key",
      fetch,
      apiUrl: "https://flow-proxy.internal.example/v1/transcribe",
    });

    await provider.transcribe({ audio: AUDIO, languageTag: "en", consentId: CONSENT, signal: SIGNAL });

    expect(calls[0]!.url).toBe("https://flow-proxy.internal.example/v1/transcribe");
  });

  it("turns an HTTP failure into a typed provider error without reading the body", async () => {
    const { fetch } = stubFetch({ detail: "No audio data provided!" }, 400);
    const provider = createWisprFlowAsrProvider({ apiKey: "synthetic-key", fetch });

    const failure = provider.transcribe({ audio: AUDIO, languageTag: "en", consentId: CONSENT, signal: SIGNAL });
    await expect(failure).rejects.toBeInstanceOf(ProviderHttpError);
    await expect(failure).rejects.toMatchObject({ status: 400 });
  });

  it("fails closed on a response that is not the documented shape", async () => {
    const { fetch } = stubFetch({ id: "x" });
    const provider = createWisprFlowAsrProvider({ apiKey: "synthetic-key", fetch });

    await expect(
      provider.transcribe({ audio: AUDIO, languageTag: "en", consentId: CONSENT, signal: SIGNAL }),
    ).rejects.toMatchObject({ status: 502 });
  });
});

describe("wisprflow provider mode", () => {
  it("does not construct or call a provider when the key is absent", () => {
    const { fetch, calls } = stubFetch({ text: "unused" });
    const result = createProviders({ demoMode: false, providerMode: "wisprflow", fetch });

    expect(result.mode).toBe("wisprflow");
    expect(result.configured).toBe(false);
    expect(result.providers).toBeUndefined();
    expect(calls).toHaveLength(0);
  });

  it("routes the asr port to Wispr Flow when the key is present", async () => {
    const { fetch, calls } = stubFetch({ text: "Synthetic patient." });
    const result = createProviders({
      demoMode: false,
      providerMode: "wisprflow",
      wisprflowKey: "synthetic-key",
      fetch,
    });

    expect(result.providers?.asr).toBeDefined();
    const output = await result.providers!.asr!.transcribe({
      audio: AUDIO,
      languageTag: "en",
      consentId: CONSENT,
      signal: SIGNAL,
    });
    expect(output.provider).toBe("wisprflow");
    expect(calls).toHaveLength(1);
  });
});

/** Every non-test source file below apps/api/src. */
function sourceFiles(): string[] {
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  const files: string[] = [];
  const walk = (directory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".ts")) files.push(path);
    }
  };
  walk(root);
  return files;
}

describe("the speech-to-text port has one door", () => {
  it("the vendor endpoint is named only inside the adapter", () => {
    const offenders = sourceFiles().filter(
      (file) => basename(file) !== "wisprflow.ts" && readFileSync(file, "utf8").includes("wisprflow.ai"),
    );
    expect(offenders).toEqual([]);
  });

  it("the adapter is constructed only by the provider factory", () => {
    const offenders = sourceFiles().filter(
      (file) =>
        !["wisprflow.ts", "factory.ts"].includes(basename(file)) &&
        readFileSync(file, "utf8").includes("createWisprFlowAsrProvider"),
    );
    expect(offenders).toEqual([]);
  });

  it("no route or middleware calls transcribe directly; the one caller is the provider route", () => {
    const root = fileURLToPath(new URL("../src/", import.meta.url));
    const callers = sourceFiles()
      .filter((file) => !file.includes(`${sep}providers${sep}`))
      .filter((file) => readFileSync(file, "utf8").includes(".transcribe("))
      .map((file) => file.slice(root.length).split(sep).join("/"));
    expect(callers).toEqual(["routes/providers.ts"]);
  });
});
