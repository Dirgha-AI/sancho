import type { FollowGraph } from "./audioGraph";

// HeadAudio 1.1.0 exports HeadAudio. Its 15 names are viseme_aa, viseme_E,
// viseme_I, viseme_O, viseme_U, viseme_PP, viseme_SS, viseme_TH, viseme_DD,
// viseme_FF, viseme_kk, viseme_nn, viseme_RR, viseme_CH and viseme_sil.
// The load API is `new HeadAudio(audioContext)`, `loadModel(url)`, and `onvalue`.
export interface VisemeAdapter {
  connect(graph: FollowGraph): Promise<void>;
  onViseme(listener: (name: string) => void): () => void;
  dispose(): void;
}

type HeadAudioInstance = {
  loadModel(url: string): Promise<void>;
  connect(node: AudioNode): void;
  disconnect(): void;
  onvalue: ((name: string, value: number) => void) | null;
  port?: { close?: () => void };
};

export async function createHeadAudioAdapter(): Promise<VisemeAdapter> {
  const module = await import("@met4citizen/headaudio/dist/headaudio.min.mjs");
  const HeadAudio = (module as { HeadAudio: new (context: AudioContext) => HeadAudioInstance }).HeadAudio;
  let instance: HeadAudioInstance | null = null;
  let listener: ((name: string) => void) | null = null;

  return {
    async connect(graph) {
      await graph.context.audioWorklet.addModule("/models/headworklet.min.mjs");
      instance = new HeadAudio(graph.context);
      instance.connect(graph.analyser);
      instance.onvalue = (name) => listener?.(name);
      await instance.loadModel("/models/model-en-mixed.bin");
    },
    onViseme(next) {
      listener = next;
      return () => {
        if (listener === next) listener = null;
      };
    },
    dispose() {
      instance?.disconnect();
      instance?.port?.close?.();
      instance = null;
      listener = null;
    },
  };
}
