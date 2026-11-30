declare module "@met4citizen/headaudio/dist/headaudio.min.mjs" {
  export class HeadAudio {
    constructor(context: AudioContext, options?: unknown);
    loadModel(url: string): Promise<void>;
    connect(node: AudioNode): void;
    disconnect(): void;
    onvalue: ((name: string, value: number) => void) | null;
    port: { close?: () => void };
  }
}
