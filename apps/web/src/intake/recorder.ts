export const MAX_TAKE_MS = 60000;
export const MAX_CONSULTATION_MS = 30 * 60000;
export const WEB_CHUNK_MS = 1000;

export interface TakeSegment {
  readonly index: number;
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly durationMs: number;
}

export interface Take {
  readonly bytes: Uint8Array;
  readonly mime: string;
  readonly durationMs: number;
  readonly segments: readonly TakeSegment[];
}

export interface RecordingSession {
  readonly sessionId: string;
  stop(): Promise<Take>;
}

export interface RecordingSegmentStore {
  put(sessionId: string, segment: TakeSegment): Promise<void>;
  list(sessionId: string): Promise<readonly TakeSegment[]>;
  delete(sessionId: string): Promise<void>;
  close?(): void;
}

interface TakeOptions {
  readonly onLevel: (rms: number) => void;
  readonly onRemaining: (ms: number) => void;
  readonly maxDurationMs?: number;
  readonly timesliceMs?: number;
  readonly onSegment?: (segment: TakeSegment) => void | Promise<void>;
}

interface ChunkedTakeOptions extends TakeOptions {
  readonly segmentStore?: RecordingSegmentStore;
}

interface StoredSegment {
  readonly sessionId: string;
  readonly index: number;
  readonly iv: ArrayBuffer;
  readonly ciphertext: ArrayBuffer;
  readonly mime: string;
  readonly durationMs: number;
}

class MemorySegmentStore implements RecordingSegmentStore {
  private readonly segments = new Map<string, TakeSegment[]>();
  async put(sessionId: string, segment: TakeSegment): Promise<void> {
    this.segments.set(sessionId, [...(this.segments.get(sessionId) ?? []), segment]);
  }
  async list(sessionId: string): Promise<readonly TakeSegment[]> {
    return [...(this.segments.get(sessionId) ?? [])].sort((left, right) => left.index - right.index);
  }
  async delete(sessionId: string): Promise<void> {
    this.segments.delete(sessionId);
  }
}

class EncryptedSegmentStore implements RecordingSegmentStore {
  private static readonly active = new Set<EncryptedSegmentStore>();
  private constructor(private readonly db: IDBDatabase, private readonly key: CryptoKey) {}

  static async open(): Promise<EncryptedSegmentStore> {
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("sancho-recording-segments", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("segments", { keyPath: ["sessionId", "index"] });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const store = new EncryptedSegmentStore(db, key);
    EncryptedSegmentStore.active.add(store);
    return store;
  }

  async put(sessionId: string, segment: TakeSegment): Promise<void> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, this.key, segment.bytes as unknown as BufferSource);
    const row: StoredSegment = { sessionId, index: segment.index, iv: iv.buffer, ciphertext, mime: segment.mime, durationMs: segment.durationMs };
    await new Promise<void>((resolve, reject) => {
      const transaction = this.db.transaction("segments", "readwrite");
      transaction.objectStore("segments").put(row);
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }

  async list(sessionId: string): Promise<readonly TakeSegment[]> {
    const rows = await new Promise<readonly StoredSegment[]>((resolve, reject) => {
      const request = this.db.transaction("segments", "readonly").objectStore("segments").getAll();
      request.onsuccess = () => resolve(request.result as StoredSegment[]);
      request.onerror = () => reject(request.error);
    });
    const segments = await Promise.all(rows.filter((row) => row.sessionId === sessionId).map(async (row) => ({
      index: row.index,
      bytes: new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: row.iv }, this.key, row.ciphertext)),
      mime: row.mime,
      durationMs: row.durationMs,
    })));
    return segments.sort((left, right) => left.index - right.index);
  }

  async delete(sessionId: string): Promise<void> {
    const rows = await new Promise<readonly StoredSegment[]>((resolve, reject) => {
      const request = this.db.transaction("segments", "readonly").objectStore("segments").getAll();
      request.onsuccess = () => resolve(request.result as StoredSegment[]);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = this.db.transaction("segments", "readwrite");
      const store = transaction.objectStore("segments");
      rows.filter((row) => row.sessionId === sessionId).forEach((row) => store.delete([row.sessionId, row.index]));
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
  }

  static closeActive(): void {
    EncryptedSegmentStore.active.forEach((store) => store.close());
  }

  close(): void {
    EncryptedSegmentStore.active.delete(this);
    this.db.close();
  }
}

export async function deleteRecordingSegmentDatabase(): Promise<void> {
  if (typeof indexedDB === "undefined") return;
  EncryptedSegmentStore.closeActive();
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase("sancho-recording-segments");
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("recording_segment_database_in_use"));
  });
}

export function pickRecordingMime(isSupported: (type: string) => boolean): "audio/webm;codecs=opus" | "audio/mp4" | null {
  if (isSupported("audio/webm;codecs=opus")) return "audio/webm;codecs=opus";
  if (isSupported("audio/mp4")) return "audio/mp4";
  return null;
}

export async function requestMicrophone(getUserMedia: (constraints: MediaStreamConstraints) => Promise<MediaStream>): Promise<MediaStream | null> {
  try { return await getUserMedia({ audio: true }); } catch { return null; }
}

export async function startChunkedTake(stream: MediaStream, opts: ChunkedTakeOptions): Promise<RecordingSession> {
  const store = opts.segmentStore ?? await EncryptedSegmentStore.open();
  return beginTake(stream, opts, store);
}

export function startTake(stream: MediaStream, opts: { onLevel: (rms: number) => void; onRemaining: (ms: number) => void }): { stop(): Promise<Take> } {
  const session = beginTake(stream, opts, new MemorySegmentStore());
  return { stop: session.stop };
}

function beginTake(stream: MediaStream, opts: TakeOptions, store: RecordingSegmentStore): RecordingSession {
  const mime = pickRecordingMime((type) => typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(type)) ?? "audio/mp4";
  const recorder = new MediaRecorder(stream, { mimeType: mime });
  const sessionId = crypto.randomUUID();
  const started = performance.now();
  const maxDurationMs = opts.maxDurationMs ?? MAX_TAKE_MS;
  const timesliceMs = opts.timesliceMs ?? WEB_CHUNK_MS;
  let timer: ReturnType<typeof setInterval> | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let animationFrame = 0;
  let ended = false;
  let segmentIndex = 0;
  let lastBoundary = started;
  let writes: Promise<void> = Promise.resolve();
  let captureError: Error | null = null;
  let result: Promise<Take> | undefined;
  const analyserContext = typeof AudioContext === "undefined" ? null : new AudioContext();
  // Android Chrome can leave a fresh AudioContext suspended: levels would
  // read silence forever and silence auto-stop would never fire. Resume it.
  if (analyserContext && analyserContext.state === "suspended") void analyserContext.resume();
  const analyser = analyserContext?.createAnalyser();
  if (analyser) {
    const source = analyserContext!.createMediaStreamSource(stream);
    source.connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);
    const tick = () => {
      if (ended) return;
      analyser.getByteTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) { const n = (sample - 128) / 128; sum += n * n; }
      opts.onLevel(Math.sqrt(sum / samples.length));
      animationFrame = requestAnimationFrame(tick);
    };
    tick();
  }
  recorder.ondataavailable = (event) => {
    if (!event.data.size) return;
    const index = segmentIndex++;
    const boundary = performance.now();
    const durationMs = Math.max(1, boundary - lastBoundary);
    lastBoundary = boundary;
    writes = writes.then(async () => {
      const segment: TakeSegment = { index, bytes: new Uint8Array(await event.data.arrayBuffer()), mime, durationMs };
      await store.put(sessionId, segment);
      await opts.onSegment?.(segment);
    }).catch((error: unknown) => {
      captureError = error instanceof Error ? error : new Error("recording_segment_persistence_failed");
    });
  };
  recorder.onerror = () => { captureError = new Error("recording_failed"); };
  recorder.start(timesliceMs);
  timer = setInterval(() => opts.onRemaining(Math.max(0, maxDurationMs - (performance.now() - started))), 100);
  const stop = () => {
    if (result) return result;
    ended = true;
    if (timer) clearInterval(timer);
    if (timeout) clearTimeout(timeout);
    if (animationFrame) cancelAnimationFrame(animationFrame);
    void analyserContext?.close();
    stream.getTracks().forEach((track) => track.stop());
    result = new Promise<Take>((resolve, reject) => {
      recorder.addEventListener("stop", () => {
        void writes.then(async () => {
          try {
            if (captureError) throw captureError;
            const segments = await store.list(sessionId);
            await store.delete(sessionId);
            const totalBytes = segments.reduce((total, segment) => total + segment.bytes.length, 0);
            const bytes = new Uint8Array(totalBytes);
            let offset = 0;
            for (const segment of segments) { bytes.set(segment.bytes, offset); offset += segment.bytes.length; }
            resolve({ bytes, mime, durationMs: performance.now() - started, segments });
          } finally {
            store.close?.();
          }
        }).catch(reject);
      }, { once: true });
      if (recorder.state !== "inactive") recorder.stop();
      else recorder.dispatchEvent(new Event("stop"));
    });
    return result;
  };
  timeout = setTimeout(() => void stop(), maxDurationMs);
  return { sessionId, stop };
}

export function combineSegments(segments: readonly TakeSegment[], mime: string): Pick<Take, "bytes" | "mime" | "segments"> {
  const bytes = new Uint8Array(segments.reduce((total, segment) => total + segment.bytes.length, 0));
  let offset = 0;
  for (const segment of segments) { bytes.set(segment.bytes, offset); offset += segment.bytes.length; }
  return { bytes, mime, segments };
}
