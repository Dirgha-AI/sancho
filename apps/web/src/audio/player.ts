let audio: HTMLAudioElement | null = null; let token = 0;
export function promptAvailable(tag: string, questionId: string, manifest: ReadonlySet<string>): boolean { return manifest.has(`${tag}/${questionId}`); }
export function currentAudioElement(): HTMLAudioElement | null { return audio; }
export function stopPrompt(): void { token++; audio?.pause(); audio = null; }
export function playPrompt(url: string): Promise<"ended" | "error" | "stopped"> { stopPrompt(); const id = ++token; const element = new Audio(url); audio = element; return new Promise((resolve) => { const finish = (result: "ended" | "error" | "stopped") => { if (id === token) { audio = null; resolve(result); } }; element.addEventListener("ended", () => finish("ended"), { once: true }); element.addEventListener("error", () => finish("error"), { once: true }); void element.play().catch(() => finish("error")); }); }
