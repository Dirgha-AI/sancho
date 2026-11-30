import { useEffect, useState } from "react";
import { createMouthDriver } from "./mouthDriver";
import { nextBlinkDelayMs, shouldRenderFrame } from "./mouth";
import type { MascotProps, MouthSource, Viseme } from "./types";

const COLORS = { body: "#0f6b40", outline: "#0a4a2c", accent: "#8fd6b0", mouth: "#f4efe4", arc: "#8fd6b0" } as const;

function reducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

function Mouth({ viseme }: { readonly viseme: Viseme }) {
  const paths: Record<Viseme, string> = {
    rest: "M49 64 Q60 68 71 64",
    open: "M47 63 Q60 84 73 63 Q60 72 47 63",
    wide: "M45 63 Q60 70 75 63 Q60 78 45 63",
    round: "M52 63 Q60 57 68 63 Q60 77 52 63",
    narrow: "M50 65 Q60 70 70 65 Q60 72 50 65",
    closed: "M49 65 Q60 69 71 65",
  };
  return <path d={paths[viseme]} fill={COLORS.mouth} stroke={COLORS.outline} strokeWidth="2" strokeLinecap="round" />;
}

function StateMarks({ state, reduced }: { readonly state: MascotProps["state"]; readonly reduced: boolean }) {
  if (state === "listening") return <path d="M25 42 Q13 52 25 62" fill="none" stroke={COLORS.accent} strokeWidth="4" strokeLinecap="round" />;
  if (state === "thinking") return <g fill={COLORS.accent}><circle cx="78" cy="39" r="3" /><circle cx="87" cy="32" r="4" /><circle cx="98" cy="29" r="5" /></g>;
  if (state === "offline") return <g stroke={COLORS.outline} strokeWidth="4" strokeLinecap="round"><path d="M78 30 Q93 22 104 36 Q112 47 100 55 H77" fill="none" /><path d="M82 25 L105 58" /></g>;
  if (state === "speaking" && reduced) return <g fill="none" stroke={COLORS.arc} strokeWidth="3" opacity="0.75" strokeLinecap="round"><path d="M87 51 Q96 60 87 69" /><path d="M94 44 Q108 60 94 76" /><path d="M101 37 Q120 60 101 83" /></g>;
  return null;
}

export default function Mascot({ state, audio }: MascotProps): React.JSX.Element {
  const [mouth, setMouth] = useState<Viseme>(audio ? "rest" : "closed");
  const [source, setSource] = useState<MouthSource>(audio ? "none" : "none");
  const [blink, setBlink] = useState(false);
  const [reduced, setReduced] = useState(reducedMotion);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(query.matches);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, []);

  useEffect(() => {
    if (reduced || (state !== "idle" && state !== "listening")) return;
    let timer = 0;
    let disposed = false;
    const blinkOnce = () => {
      if (disposed) return;
      setBlink(true);
      timer = window.setTimeout(() => { setBlink(false); timer = window.setTimeout(blinkOnce, nextBlinkDelayMs(Math.random)); }, 140);
    };
    timer = window.setTimeout(blinkOnce, nextBlinkDelayMs(Math.random));
    return () => { disposed = true; window.clearTimeout(timer); };
  }, [reduced, state]);

  useEffect(() => {
    if (!audio || reduced) return;
    let disposed = false;
    let frame = 0;
    let lastFrame: number | null = null;
    let driver: Awaited<ReturnType<typeof createMouthDriver>> | null = null;
    void createMouthDriver(audio).then((created) => {
      if (disposed) { created.dispose(); return; }
      driver = created;
      setSource(created.source);
      const tick = (now: number) => {
        if (disposed) return;
        if (document.visibilityState !== "hidden" && shouldRenderFrame(now, lastFrame)) {
          lastFrame = now;
          setMouth(created.current());
        }
        frame = window.requestAnimationFrame(tick);
      };
      frame = window.requestAnimationFrame(tick);
    }).catch(() => setSource("none"));
    return () => { disposed = true; window.cancelAnimationFrame(frame); driver?.dispose(); };
  }, [audio, reduced]);

  return (
    <svg aria-hidden="true" focusable="false" data-state={state} data-mouth={mouth} data-mouth-source={source} viewBox="0 0 128 112" width="128" height="112" role="presentation">
      <path d="M29 22 Q60 4 91 22 Q111 35 105 69 Q99 100 60 102 Q21 100 15 69 Q9 35 29 22Z" fill={COLORS.body} stroke={COLORS.outline} strokeWidth="4" />
      <circle cx="40" cy="48" r="5" fill={COLORS.mouth} />
      <circle cx="80" cy="48" r="5" fill={COLORS.mouth} />
      <path d={blink ? "M34 48 Q40 52 46 48 M74 48 Q80 52 86 48" : "M35 43 Q40 39 45 43 M75 43 Q80 39 85 43"} fill="none" stroke={COLORS.mouth} strokeWidth="3" strokeLinecap="round" />
      <Mouth viseme={mouth} />
      <StateMarks state={state} reduced={reduced} />
    </svg>
  );
}
