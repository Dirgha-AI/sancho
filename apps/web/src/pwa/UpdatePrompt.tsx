import { useEffect, useState } from "react";
import { applyUpdate } from "./update";

export function UpdatePrompt() {
  const [available, setAvailable] = useState(false);
  useEffect(() => {
    const show = () => setAvailable(true);
    window.addEventListener("pwa-update-available", show);
    return () => window.removeEventListener("pwa-update-available", show);
  }, []);
  if (!available) return null;
  return <aside role="status" className="fixed inset-x-4 bottom-4 z-50 mx-auto flex max-w-xl items-center justify-between gap-4 rounded-xl border bg-[var(--color-surface)] p-4 shadow-lg"><span>A new version is ready.</span><button type="button" className="min-h-touch rounded-lg bg-[var(--color-action)] px-4 font-semibold text-[var(--color-action-ink)]" onClick={() => void applyUpdate()}>Update</button></aside>;
}
