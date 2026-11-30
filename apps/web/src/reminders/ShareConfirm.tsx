import type { ApprovedInstruction } from "@sancho/core";
import { useState } from "react";
import { Button } from "../ui/button";
import { buildShareText, shareOrCopy } from "./share";
export function ShareConfirm({ instruction, nextDueLocal, onDone }: { readonly instruction: ApprovedInstruction; readonly nextDueLocal: string | null; readonly onDone: () => void }): React.JSX.Element {
 const [status, setStatus] = useState<string | null>(null); const text = buildShareText({ medicineName: instruction.medicineName, strength: instruction.strength, instructionText: instruction.instructionText, reviewed: instruction.instructionReview === "reviewed", nextDueLocal });
 const share = async () => { const result = await shareOrCopy(text); if (result === "copied") setStatus("Copied. Paste it into a message yourself."); else if (result === "cancelled") setStatus(null); else if (result === "shared") onDone(); else setStatus("Sharing is unavailable on this phone."); };
 return <section aria-labelledby="share-title" className="grid gap-4 rounded-xl border p-4"><h2 id="share-title">Confirm what to share</h2><pre className="whitespace-pre-wrap rounded bg-muted p-3 font-sans">{text}</pre><Button type="button" onClick={() => void share()}>Share this text</Button>{status ? <p role="status">{status}</p> : null}</section>;
}
