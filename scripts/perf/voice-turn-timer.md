# Voice turn timer - press-to-first-audio

Measures the latency a patient actually feels in a voice turn: from the
press that submits the turn to the first audible sample of the reply, on
the same device. Recorded in milliseconds.

**Measured baseline: not recorded yet.** Fill the table at the bottom from
a run; do not copy numbers from another device, build or voice path.

## Exact definition

- **t0 - press.** The input event that submits the patient's turn:
  `pointerdown` on the send/stop control, or `keydown` for Enter/Space
  while that control has focus. When more than one fires (pointerdown,
  then click), take the earliest.
- **t1 - first audio.** The first audible output of the reply:
  - server or local audio element: the `playing` event on the
    `HTMLMediaElement`, which fires when playback actually starts;
  - browser speech synthesis: `SpeechSynthesisUtterance.onstart`;
  - tone-cue fallback (no speech engine, no server TTS): the tone start,
    labelled `tone` and recorded separately;
  - no audible path at all: record `no audio` and do not count the turn.
- **latency = t1 - t0**, rounded to whole milliseconds.

What this includes: speech recognition of the turn, the server round trip
and model time, TTS synthesis and playback start. What it excludes: time
the patient spends speaking or thinking, and anything after first audio.
It is not a model latency and not a network latency - it is the whole
turn as the patient experiences it.

## Procedure (10 turns)

1. Use the voice entry on the target device (`/voice`, or the chat in
   `/intake`). Same language, same synthetic case, same network for all
   ten turns.
2. Open the browser devtools console and paste the instrumentation snippet
   once. It survives until reload; re-paste after a reload.
3. Wait until the app is idle (no speaking, no thinking indicator).
4. Clear the log: `__voiceTurn.length = 0`.
5. Press once to submit the turn. Do not press again until audio starts.
6. When the reply starts, read the result with the readout snippet and
   write it down with the voice path (`speech` or `audio`).
7. Repeat 10 times. Discard a turn only for a stated reason (double press,
   no audible path, reload) and record the reason.

## Instrumentation snippet (paste once, in the console)

```js
window.__voiceTurn = [];
addEventListener("pointerdown", (event) => {
  __voiceTurn.push({ kind: "press", t: performance.now(), via: "pointer" });
}, true);
addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    __voiceTurn.push({ kind: "press", t: performance.now(), via: "key" });
  }
}, true);
const originalPlay = HTMLMediaElement.prototype.play;
HTMLMediaElement.prototype.play = function play() {
  const element = this;
  element.addEventListener("playing", () => {
    __voiceTurn.push({ kind: "audio", t: performance.now() });
  }, { once: true });
  return originalPlay.call(element);
};
const originalSpeak = window.speechSynthesis?.speak?.bind(window.speechSynthesis);
if (originalSpeak) {
  window.speechSynthesis.speak = (utterance) => {
    const previousStart = utterance.onstart;
    utterance.onstart = (event) => {
      __voiceTurn.push({ kind: "speech", t: performance.now() });
      previousStart?.call(utterance, event);
    };
    originalSpeak(utterance);
  };
}
```

## Readout snippet (after each turn)

```js
(() => {
  const press = __voiceTurn.find((entry) => entry.kind === "press");
  const audio = __voiceTurn.find(
    (entry) => entry.kind !== "press" && (!press || entry.t >= press.t),
  );
  if (!press) return "no press recorded";
  if (!audio) return "no audio yet";
  return { press: press.via, path: audio.kind, ms: Math.round(audio.t - press.t) };
})();
```

## Fallback when the console is not available (release Android build)

Record the screen and the system audio at 60 fps, then count frames. On a
Linux/X11 desktop:

```bash
ffmpeg -f x11grab -framerate 60 -video_size 1280x720 -i "$DISPLAY" \
  -f pulse -i default -t 20 -c:v libx264 -preset ultrafast -c:a aac \
  /tmp/opencode/voice-turn.mkv

# first audible sample, in seconds on the audio stream:
ffmpeg -i /tmp/opencode/voice-turn.mkv -af silencedetect=noise=-35dB:d=0.05 \
  -f null - 2>&1 | grep -m1 "silence_end"

# press moment: step frames around the press and note the frame number
```

`latency = audio onset (s) x 1000 - press frame / 60 x 1000`, resolution
about one frame (16.7 ms at 60 fps). For a phone, record with a tool that
captures screen and audio together (for example scrcpy with audio), or a
second camera pointed at screen and speaker; a camera recording adds its
own offset, so state that in the notes.

## Recording table

| Date | Commit | Device | Browser | Voice path | Network | Turns | Median (ms) | Min (ms) | Max (ms) | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| _(empty - measured baseline not recorded yet)_ | | | | | | | | | | |

With 10 turns report median/min/max only; the max is the tail, not a p95.
Do not compare rows across devices, voice paths or network conditions -
they are different measurements.
