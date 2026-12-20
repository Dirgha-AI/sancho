import { useState } from "react";
import { useStrings } from "../i18n/useStrings";
import { Button } from "../ui/button";
import { Link } from "../ui/router";
import { routePath } from "../ui/routes";
import type { StorageLike } from "./gateState";
import { completeHandover } from "./handoverAction";

export interface LockedScreenProps {
  /**
   * `locked` — a shared-device session is locked and can be handed over.
   * `indeterminate` — the stored device state could not be read, so the screen
   * fails closed: no handover form, only retry and wipe.
   */
  readonly variant: "locked" | "indeterminate";
  readonly storage: StorageLike | undefined;
  readonly nowISO: () => string;
  readonly onResolved?: () => void;
}

/**
 * Eager lock screen. Deliberately imports nothing from the store, the export
 * path, the recorder or the core schemas: those arrive only when the user acts.
 */
export function LockedDeviceScreen({
  variant,
  storage,
  nowISO,
  onResolved,
}: LockedScreenProps): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const [nextCode, setNextCode] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [busy, setBusy] = useState(false);

  const handover = async () => {
    setBusy(true);
    setError("");
    setMessage("");
    const outcome = await completeHandover({ storage, code: nextCode, nowISO: nowISO() });
    setBusy(false);
    if (!outcome.ok) {
      setError(
        outcome.reason === "invalid_code"
          ? isHindi
            ? "अगले मरीज़ का कोड डालें।"
            : "Enter the next patient's code."
          : isHindi
            ? "हैंडओवर नहीं हो सका। फ़ोन लॉक ही रहेगा।"
            : "Handover failed. The phone stays locked.",
      );
      return;
    }
    setNextCode("");
    setMessage(
      isHindi
        ? "अगला मरीज़ तैयार है। पिछले मरीज़ का डेटा छिपा हुआ है।"
        : "Next patient is ready. The previous patient's data stays hidden.",
    );
    onResolved?.();
  };

  const wipe = async () => {
    setBusy(true);
    setError("");
    try {
      const { wipeAllLocalData } = await import("./wipeLocal");
      await wipeAllLocalData();
    } catch {
      setBusy(false);
      setError(
        isHindi
          ? "डेटा हट नहीं सका। फ़ोन लॉक ही है।"
          : "Delete failed. The phone stays locked.",
      );
    }
  };

  const heading =
    variant === "locked"
      ? isHindi
        ? "यह फ़ोन लॉक है"
        : "This phone is locked"
      : isHindi
        ? "इस फ़ोन की स्थिति जाँची नहीं जा सकी"
        : "This phone's state could not be checked";

  const explanation =
    variant === "locked"
      ? isHindi
        ? "पिछले मरीज़ का डेटा छिपा हुआ है। अगले मरीज़ को फ़ोन देने के लिए उनका कोड डालें।"
        : "The previous patient's records are hidden. Enter the next patient's code to hand over this phone."
      : isHindi
        ? "सुरक्षा के लिए ऐप कुछ नहीं दिखा रहा। फिर कोशिश करें या इस फ़ोन का सारा डेटा मिटाएँ।"
        : "For safety the app is showing nothing. Try again, or delete all data on this phone.";

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6" aria-labelledby="device-locked-heading">
      <header className="grid gap-2">
        <h1 id="device-locked-heading" className="text-3xl font-semibold">
          {heading}
        </h1>
        <p role="status" className="text-base text-muted-foreground">
          {explanation}
        </p>
      </header>

      {variant === "locked" ? (
        <section aria-labelledby="handover-heading" className="grid gap-4 rounded-2xl border border-border bg-card p-5 shadow-soft">
          <h2 id="handover-heading" className="text-xl font-semibold">
            {isHindi ? "अगले मरीज़ को फ़ोन दें" : "Hand over to the next patient"}
          </h2>
          <label htmlFor="next-patient-code" className="grid gap-1 text-base font-medium">
            <span>{isHindi ? "अगले मरीज़ का कोड (नाम नहीं)" : "Next patient code (not a name)"}</span>
            <input
              id="next-patient-code"
              value={nextCode}
              onChange={(event) => setNextCode(event.target.value)}
              autoComplete="off"
              className="min-h-14 rounded-lg border border-input bg-background px-3 text-base"
            />
          </label>
          {error !== "" ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
          <Button onClick={() => void handover()} disabled={busy} className="w-full sm:w-fit">
            {isHindi ? "अगले मरीज़ को फ़ोन दें" : "Hand over to next patient"}
          </Button>
          <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{message}</p>
        </section>
      ) : (
        <section aria-labelledby="degraded-heading" className="grid gap-4 rounded-2xl border border-border bg-card p-5 shadow-soft">
          <h2 id="degraded-heading" className="text-xl font-semibold">
            {isHindi ? "कोई मरीज़ डेटा नहीं दिखाया जा रहा" : "No patient data is shown"}
          </h2>
          {error !== "" ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
          <Button variant="outline" onClick={() => onResolved?.()} disabled={busy} className="w-full sm:w-fit">
            {isHindi ? "फिर कोशिश करें" : "Try again"}
          </Button>
        </section>
      )}

      <section aria-labelledby="wipe-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="wipe-heading" className="text-xl font-semibold">
          {isHindi ? "इस फ़ोन का सारा डेटा मिटाएँ" : "Delete all data on this phone"}
        </h2>
        {confirmWipe ? (
          <div className="flex flex-wrap gap-3">
            <Button variant="destructive" onClick={() => void wipe()} disabled={busy}>
              {isHindi ? "हाँ, सारा डेटा मिटाएँ" : "Yes, delete everything"}
            </Button>
            <Button variant="ghost" onClick={() => setConfirmWipe(false)} disabled={busy}>
              {isHindi ? "रद्द करें" : "Cancel"}
            </Button>
          </div>
        ) : (
          <Button variant="ghost" onClick={() => setConfirmWipe(true)} disabled={busy} className="w-full sm:w-fit">
            {isHindi ? "सारा डेटा मिटाएँ" : "Delete all data"}
          </Button>
        )}
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{message}</p>
      </section>

      <p className="text-sm text-muted-foreground">
        <Link href={routePath("settings")} className="font-medium text-primary underline-offset-4 hover:underline">
          {isHindi ? "सेटिंग्स पर वापस जाएँ" : "Back to settings"}
        </Link>
      </p>
    </main>
  );
}

export { LockedDeviceScreen as LockedScreen };
