import { bundledRegistry, type CapabilityTier, type LanguageEntry } from "@sancho/core";
import { z } from "zod";

export const ModelPackInstallState = z.enum(["not_installed", "installed", "removing", "failed"]);
export type ModelPackInstallState = z.infer<typeof ModelPackInstallState>;
export const ModelPackReviewStatus = z.enum(["reviewed", "machine_draft", "unverified"]);
export type ModelPackReviewStatus = z.infer<typeof ModelPackReviewStatus>;

export const ModelPackSchema = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]+$/),
  name: z.string().min(1),
  languages: z.array(z.string().min(1)).min(1),
  capability: z.enum(["full_voice", "voice_no_tts", "transcribe_only", "record_only", "text_only", "unsupported"]),
  sizeBytes: z.number().int().positive(),
  licence: z.string().min(1),
  sourceUrl: z.string().url(),
  runtime: z.string().min(1),
  review: ModelPackReviewStatus,
  weightsVerified: z.boolean(),
  featureFlag: z.string().min(1),
});
export type ModelPack = z.infer<typeof ModelPackSchema>;

export const ModelPackStateSchema = z.strictObject({ packId: z.string(), state: ModelPackInstallState, updatedAt: z.string() });
export type ModelPackState = z.infer<typeof ModelPackStateSchema>;

/** Metadata only. No model weights are bundled or downloaded by this registry. */
export const MODEL_PACKS: readonly ModelPack[] = ModelPackSchema.array().parse([
  {
    id: "whisper-webgpu-tiny-guarded",
    name: "Whisper Tiny WebGPU (guarded adapter)",
    languages: ["en", "hi", "ta", "ar"],
    capability: "transcribe_only",
    sizeBytes: 750_000_000,
    licence: "MIT for the application; model weights require separate verification",
    sourceUrl: "https://github.com/whisper-web-online/whisper-web",
    runtime: "Optional WebGPU/WebAssembly runtime; model weights are not included",
    review: "unverified",
    weightsVerified: false,
    featureFlag: "VITE_LOCAL_ASR",
  },
]);

const STORAGE_KEY = "vc.model-pack-state";
export function validateModelPackRegistry(raw: unknown): readonly ModelPack[] { return ModelPackSchema.array().parse(raw); }
export function packsForLanguage(language: LanguageEntry | string): readonly ModelPack[] {
  const tag = typeof language === "string" ? language : language.bcp47;
  const base = tag.split("-")[0] ?? tag;
  return MODEL_PACKS.filter((pack) => pack.languages.includes(tag) || pack.languages.includes(base));
}
export function languageCapability(language: LanguageEntry | string): CapabilityTier {
  const entry = typeof language === "string" ? bundledRegistry.find((item) => item.bcp47 === language) : language;
  return entry?.tier ?? "record_only";
}
function readStates(storage: Pick<Storage, "getItem" | "setItem"> | undefined = typeof localStorage === "undefined" ? undefined : localStorage): readonly ModelPackState[] {
  if (!storage) return [];
  try { return ModelPackStateSchema.array().parse(JSON.parse(storage.getItem(STORAGE_KEY) ?? "[]")); } catch { return []; }
}
function writeStates(states: readonly ModelPackState[], storage: Pick<Storage, "getItem" | "setItem"> | undefined = typeof localStorage === "undefined" ? undefined : localStorage): void { storage?.setItem(STORAGE_KEY, JSON.stringify(states)); }
export function getModelPackState(packId: string, storage?: Pick<Storage, "getItem" | "setItem">): ModelPackState {
  return readStates(storage).find((state) => state.packId === packId) ?? { packId, state: "not_installed", updatedAt: new Date(0).toISOString() };
}
export function setModelPackState(packId: string, state: ModelPackInstallState, storage?: Pick<Storage, "getItem" | "setItem">): ModelPackState {
  if (!MODEL_PACKS.some((pack) => pack.id === packId)) throw new Error("unknown model pack");
  const next = { packId, state, updatedAt: new Date().toISOString() } satisfies ModelPackState;
  writeStates([...readStates(storage).filter((item) => item.packId !== packId), next], storage);
  return next;
}
export function removeModelPack(packId: string, storage?: Pick<Storage, "getItem" | "setItem">): ModelPackState { return setModelPackState(packId, "not_installed", storage); }
export const MODEL_PACK_STORAGE_KEY = STORAGE_KEY;
