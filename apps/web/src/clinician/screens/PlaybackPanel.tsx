import { useCallback, useEffect, useRef, useState } from "react";
import type { CaseRecord } from "@sancho/core";
import { openLocalStore } from "@/store/local";
import { useStrings } from "@/i18n/useStrings";
import "../strings";
import { factMoments, reachedEnd, type PlaybackWindow } from "../model/playback";

/**
 * Object URL for the case's on-device audio (X23: shared by the panel and by
 * FactRow inline playback), or null while unavailable / when disabled. The
 * audio is read from the on-device store, so it never leaves the device and
 * playback works with no network. The URL is revoked on cleanup.
 */
export function useCaseAudioSrc(recordId: string, enabled = true): string | null {
  const [src, setSrc] = useState<string | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let objectUrl: string | null = null;
    let cancelled = false;
    void (async () => {
      try {
        const store = await openLocalStore();
        const media = await store.readMediaBytes(recordId);
        const audio = media.find((entry) => entry.kind === "audio");
        if (audio === undefined || cancelled) return;
        // Copy onto an explicit ArrayBuffer so the bytes are a valid BlobPart.
        const bytes = new Uint8Array(new ArrayBuffer(audio.bytes.length));
        bytes.set(audio.bytes);
        objectUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/webm" }));
        setSrc(objectUrl);
      } catch {
        // No on-device audio for this case: playback stays unavailable.
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl !== null) URL.revokeObjectURL(objectUrl);
      setSrc(null);
    };
  }, [recordId, enabled]);
  return src;
}

/**
 * Plays the exact seconds of the patient's own recording that a fact came from
 * (demo Scene 3). The audio is read from the on-device store, so it never leaves the
 * device and playback works with no network.
 *
 * It renders nothing when the case has no audio, or when no fact carries a time
 * window — the panel never plays the whole recording as a stand-in for a span.
 */
export function PlaybackPanel({ record }: { readonly record: CaseRecord }): React.JSX.Element | null {
  const { text } = useStrings();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string | null>(null);
  const moments = factMoments(record.facts);
  const src = useCaseAudioSrc(record.id, moments.length > 0);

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
        {text("clinicianCase.playMomentTitle")}
      </h2>
      <audio
        ref={audioRef}
        className="mt-2 w-full max-w-full"
        controls
        preload="metadata"
        src={src}
        onTimeUpdate={onTimeUpdate}
        aria-label={text("clinicianCase.audioEvidence")}
      >
        {text("clinicianCase.audioUnavailable")}
      </audio>
      <ul className="mt-2 grid gap-1">
        {moments.map((moment) => (
          <li key={moment.factId}>
            <button
              type="button"
              className="rounded border px-3 py-1 text-sm"
              onClick={() => play(moment.factId, moment.window)}
            >
              {text("clinicianCase.playMoment", {
                key: moment.key,
                start: moment.window.startSeconds.toFixed(1),
                stop: moment.window.stopSeconds.toFixed(1),
              })}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
