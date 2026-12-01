import { useCallback, useEffect, useRef, useState } from "react";
import type { CaseRecord } from "@sancho/core";
import { openLocalStore } from "@/store/local";
import { factMoments, reachedEnd, type PlaybackWindow } from "../model/playback";

/**
 * Plays the exact seconds of the patient's own recording that a fact came from
 * (demo Scene 3). The audio is read from the on-device store, so it never leaves the
 * device and playback works with no network.
 *
 * It renders nothing when the case has no audio, or when no fact carries a time
 * window — the panel never plays the whole recording as a stand-in for a span.
 */
export function PlaybackPanel({ record }: { readonly record: CaseRecord }): React.JSX.Element | null {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const moments = factMoments(record.facts);

  useEffect(() => {
    let objectUrl: string | null = null;
    let cancelled = false;
    void (async () => {
      try {
        const store = await openLocalStore();
        const media = await store.readMediaBytes(record.id);
        const audio = media.find((entry) => entry.kind === "audio");
        if (audio === undefined || cancelled) return;
        // Copy onto an explicit ArrayBuffer so the bytes are a valid BlobPart.
        const bytes = new Uint8Array(new ArrayBuffer(audio.bytes.length));
        bytes.set(audio.bytes);
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/webm" }));
        setSrc(objectUrl);
      } catch {
        // No on-device audio for this case: the panel stays hidden.
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
    };
  }, [record.id]);

  const play = useCallback((factId: string, window: PlaybackWindow) => {
    const audio = audioRef.current;
    if (audio === null) return;
    audio.currentTime = window.startSeconds;
    setPlaying(factId);
    void audio.play().catch(() => setPlaying(null));
  }, []);

  const onTimeUpdate = useCallback(() => {
    const audio = audioRef.current;
    if (audio === null || playing === null) return;
    const moment = moments.find((candidate) => candidate.factId === playing);
    if (moment === undefined) return;
    if (reachedEnd(audio.currentTime, moment.window)) {
      audio.pause();
      setPlaying(null);
    }
  }, [playing, moments]);

  if (src === null || moments.length === 0) return null;

  return (
    <section aria-labelledby="moments-title" className="rounded-xl border bg-muted/30 p-4">
      <h2 id="moments-title" className="text-sm font-semibold">
        Play the moment behind a fact
      </h2>
      <audio
        ref={audioRef}
        className="mt-2 w-full max-w-full"
        controls
        preload="metadata"
        src={src}
        onTimeUpdate={onTimeUpdate}
        aria-label="Patient audio evidence"
      >
        Audio playback is unavailable in this browser.
      </audio>
      <ul className="mt-2 grid gap-1">
        {moments.map((moment) => (
          <li key={moment.factId}>
            <button
              type="button"
              className="rounded border px-3 py-1 text-sm"
              onClick={() => play(moment.factId, moment.window)}
            >
              {`Play “${moment.key}” (${moment.window.startSeconds.toFixed(1)}–${moment.window.stopSeconds.toFixed(1)}s)`}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
