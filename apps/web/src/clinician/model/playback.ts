/**
 * Playing one moment of a patient's recording (demo Scene 3).
 *
 * A fact points at a time window of the case audio. These helpers turn that window
 * into what an `<audio>` element needs, so the clinician hears the patient's own
 * voice for the exact seconds a fact came from — not the whole recording.
 */

export interface PlaybackWindow {
  readonly startSeconds: number;
  readonly stopSeconds: number;
}

/**
 * A window to play, or `null` when the input cannot describe one. Fails closed: a
 * missing, negative or empty window plays nothing rather than the whole recording.
 */
export function playbackWindow(startMs: number, endMs: number): PlaybackWindow | null {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return null;
  if (startMs < 0 || endMs <= startMs) return null;
  return { startSeconds: startMs / 1000, stopSeconds: endMs / 1000 };
}

/** True when playback has reached the end of the window and must stop. */
export function reachedEnd(currentSeconds: number, window: PlaybackWindow): boolean {
  return currentSeconds >= window.stopSeconds;
}

/**
 * The linked audio segment of one fact (X23), for inline seek-and-play in its
 * row. Unlike `factMoments`, this does not require a per-fact audio blob id:
 * the case recording is the audio being played, and the fact's segment range
 * selects where in it to start. Fails closed to `null` (play nothing) when
 * the range is missing, empty or inverted — never the whole recording.
 */
export function factPlaybackWindow(fact: {
  readonly evidenceRef?: {
    readonly audioStartMs?: number;
    readonly audioEndMs?: number;
  };
}): PlaybackWindow | null {
  const ref = fact.evidenceRef;
  if (ref === undefined) return null;
  return playbackWindow(ref.audioStartMs ?? Number.NaN, ref.audioEndMs ?? Number.NaN);
}

/** The moments a case can play, one per fact that carries a time window. */
export function factMoments(
  facts: readonly {
    readonly id: string;
    readonly key: string;
    readonly evidenceRef?: {
      readonly audioBlobId?: string;
      readonly audioStartMs?: number;
      readonly audioEndMs?: number;
    };
  }[],
): readonly { readonly factId: string; readonly key: string; readonly audioBlobId: string; readonly window: PlaybackWindow }[] {
  const moments: { factId: string; key: string; audioBlobId: string; window: PlaybackWindow }[] = [];
  for (const fact of facts) {
    const ref = fact.evidenceRef;
    if (ref?.audioBlobId === undefined) continue;
    const window = playbackWindow(ref.audioStartMs ?? Number.NaN, ref.audioEndMs ?? Number.NaN);
    if (window === null) continue;
    moments.push({ factId: fact.id, key: fact.key, audioBlobId: ref.audioBlobId, window });
  }
  return moments;
}
