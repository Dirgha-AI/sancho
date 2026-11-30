import type { ApprovedInstruction } from "@sancho/core";
import { useEffect, useState } from "react";
import { AvatarSlot } from "../avatar/AvatarSlot";
import { currentAudioElement } from "../audio/player";
import { Button } from "../ui/button";
import { createAdherenceEvent } from "./model/adherence";
import { addRegisteredEvent } from "./model/create";
import type { AdherenceAction } from "./model/types";
import { chime } from "./audioPort";

export function CallOverlay({ instruction, text, dueAtISO, onClose }: { readonly instruction: ApprovedInstruction; readonly text: string; readonly dueAtISO: string; readonly onClose: () => void }): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  useEffect(() => { void chime(); }, []);
  const choose = async (action: AdherenceAction) => { setBusy(true); const event = createAdherenceEvent({ instructionId: instruction.prescriptionId, dueAtISO, action, nowMs: Date.now() }); addRegisteredEvent(instruction.prescriptionId, event); if (action !== "taken") await chime(); setBusy(false); onClose(); };
  const body = text.split("\n").filter((line) => line.trim() !== instruction.medicineName && line.trim() !== instruction.strength).join("\n");
  return <section role="dialog" aria-modal="true" aria-labelledby="incoming-call-title" className="fixed inset-0 z-20 grid content-center gap-5 overflow-y-auto overscroll-contain bg-background px-4 py-6 pb-[calc(1.5rem+env(safe-area-inset-bottom))]"><div className="mx-auto grid w-full max-w-md gap-5 rounded-3xl border-4 border-primary p-6 shadow-xl"><p className="text-sm font-semibold uppercase tracking-wide">Incoming medicine reminder</p><h1 id="incoming-call-title" className="text-3xl">{instruction.medicineName}</h1><p className="text-xl">{instruction.strength}</p><p className="whitespace-pre-line text-lg" lang={instruction.patientLanguage}>{body}</p><AvatarSlot screen="reminders" enabled state="speaking" audio={currentAudioElement()} /><div className="grid gap-3 sm:grid-cols-3"><Button type="button" disabled={busy} onClick={() => void choose("taken")}>Taken</Button><Button type="button" variant="outline" disabled={busy} onClick={() => void choose("snoozed")}>Snooze 10 minutes</Button><Button type="button" variant="outline" disabled={busy} onClick={() => void choose("skipped")}>Skip</Button></div></div></section>;
}
