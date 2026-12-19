import { useState } from "react";
import {
  CaregiverProxyConsent,
  MinorConsent,
  createUuidV4,
  evaluateCaregiverProxy,
  evaluateMinorConsent,
} from "@sancho/core";
import { browserStorage } from "../i18n/prefs";
import { useStrings } from "../i18n/useStrings";
import { Button } from "../ui/button";
import { Link } from "../ui/router";
import { routePath } from "../ui/routes";
import { openLocalStore } from "../store/local";
import { downloadZip } from "../export/export";
import { appendSharedDeviceAudit, type StorageLike } from "./audit";
import {
  handoverSharedDevice,
  lockSharedDevice,
  readSharedDeviceState,
  startSharedDevice,
  subjectRefForCode,
  type SharedDeviceState,
} from "./session";
import { exportSubjectEntries, wipeSubjectData } from "./subjectData";

export interface SharedDeviceScreenProps {
  readonly storage?: StorageLike;
  readonly nowISO?: () => string;
}

function nowDefault(): string {
  return new Date().toISOString();
}

/** Locked-state view: shows no previous patient data, only the handover form. */
export function LockedDeviceScreen({
  state,
  storage,
  nowISO,
  onState,
}: {
  readonly state: SharedDeviceState;
  readonly storage: StorageLike | undefined;
  readonly nowISO: () => string;
  readonly onState: (next: SharedDeviceState) => void;
}): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const [nextCode, setNextCode] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const handover = () => {
    const code = nextCode.trim();
    if (code === "") {
      setError(isHindi ? "अगले मरीज़ का कोड डालें।" : "Enter the next patient's code.");
      return;
    }
    const nextSubjectId = subjectRefForCode(code);
    const atISO = nowISO();
    const result = handoverSharedDevice({ storage, nextSubjectId, nowISO: atISO });
    if (!result.ok) {
      setError(isHindi ? "हैंडओवर नहीं हो सका। पहले फ़ोन लॉक करें।" : "Handover failed. Lock the phone first.");
      return;
    }
    appendSharedDeviceAudit(storage, {
      action: "handover_completed",
      actorRef: nextSubjectId,
      atISO,
      metadata: {
        previous_subject_cleared: true,
        locked: true,
        epoch: result.state.session.epoch,
      },
    });
    setError("");
    setMessage(isHindi ? "अगला मरीज़ तैयार है। पिछले मरीज़ का डेटा छिपा हुआ है।" : "Next patient is ready. The previous patient's data stays hidden.");
    setNextCode("");
    onState(result.state);
  };

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6" aria-labelledby="device-locked-heading">
      <header className="grid gap-2">
        <h1 id="device-locked-heading" className="text-3xl font-semibold">
          {isHindi ? "यह फ़ोन लॉक है" : "This phone is locked"}
        </h1>
        <p role="status" className="text-base text-muted-foreground">
          {isHindi
            ? "पिछले मरीज़ का डेटा छिपा हुआ है। अगले मरीज़ को फ़ोन देने के लिए उनका कोड डालें।"
            : "The previous patient's records are hidden. Enter the next patient's code to hand over this phone."}
        </p>
      </header>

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
        <Button onClick={handover} className="w-full sm:w-fit">
          {isHindi ? "अगले मरीज़ को फ़ोन दें" : "Hand over to next patient"}
        </Button>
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

export function SharedDeviceScreen({ storage = browserStorage(), nowISO = nowDefault }: SharedDeviceScreenProps): React.JSX.Element {
  const { language } = useStrings();
  const isHindi = language.bcp47 === "hi" || language.bcp47 === "hi-Latn";
  const [state, setState] = useState<SharedDeviceState | null>(() => readSharedDeviceState(storage));
  const [label, setLabel] = useState("Shared clinic phone");
  const [subjectCode, setSubjectCode] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [busy, setBusy] = useState(false);

  const [caregiverCode, setCaregiverCode] = useState("");
  const [caregiverExplicit, setCaregiverExplicit] = useState(false);
  const [caregiverGranted, setCaregiverGranted] = useState(false);
  const [caregiverStatus, setCaregiverStatus] = useState("");

  const [minorCode, setMinorCode] = useState("");
  const [minorDob, setMinorDob] = useState("");
  const [guardianConsent, setGuardianConsent] = useState(false);
  const [minorAssent, setMinorAssent] = useState(false);
  const [minorExplicit, setMinorExplicit] = useState(false);
  const [minorStatus, setMinorStatus] = useState("");

  if (state !== null && state.session.locked) {
    return <LockedDeviceScreen state={state} storage={storage} nowISO={nowISO} onState={setState} />;
  }

  const start = () => {
    const code = subjectCode.trim();
    if (label.trim() === "" || code === "") {
      setError(isHindi ? "फ़ोन का नाम और मरीज़ का कोड भरें।" : "Enter a phone label and a patient code.");
      return;
    }
    const subjectId = subjectRefForCode(code);
    const atISO = nowISO();
    const next = startSharedDevice({
      storage,
      label: label.trim(),
      subjectId,
      nowISO: atISO,
    });
    appendSharedDeviceAudit(storage, {
      action: "device_profile_created",
      actorRef: subjectId,
      atISO,
      metadata: { shared: true, lock_after_minutes: next.profile.lockAfterMinutes },
    });
    appendSharedDeviceAudit(storage, {
      action: "session_unlocked",
      actorRef: subjectId,
      atISO,
      metadata: { epoch: next.session.epoch },
    });
    setError("");
    setMessage(isHindi ? "साझा फ़ोन तैयार है।" : "Shared phone is ready.");
    setState(next);
  };

  const lock = () => {
    if (state === null || state.session.activeSubjectId === null) return;
    const actorRef = state.session.activeSubjectId;
    const atISO = nowISO();
    const next = lockSharedDevice({ storage, nowISO: atISO });
    if (next === null) return;
    appendSharedDeviceAudit(storage, {
      action: "session_locked",
      actorRef,
      atISO,
      metadata: { epoch: next.session.epoch, locked: true },
    });
    setError("");
    setMessage("");
    setState(next);
  };

  const exportMine = async () => {
    if (state === null || state.session.activeSubjectId === null) return;
    setBusy(true);
    setError("");
    try {
      const store = await openLocalStore();
      const entries = await exportSubjectEntries({
        store,
        session: state.session,
        subjectId: state.session.activeSubjectId,
        storage,
        nowISO: nowISO(),
      });
      downloadZip(entries, `sancho-patient-${nowISO().slice(0, 10)}.zip`);
      setMessage(isHindi ? "आपका डेटा डाउनलोड हो गया।" : "Your data was downloaded.");
    } catch {
      setError(isHindi ? "डाउनलोड नहीं हो सका।" : "Export failed. Nothing was changed.");
    } finally {
      setBusy(false);
    }
  };

  const wipeMine = async () => {
    if (state === null || state.session.activeSubjectId === null) return;
    setBusy(true);
    setError("");
    try {
      const store = await openLocalStore();
      const { deletedCases } = await wipeSubjectData({
        store,
        session: state.session,
        subjectId: state.session.activeSubjectId,
        storage,
        nowISO: nowISO(),
      });
      const locked = lockSharedDevice({ storage, nowISO: nowISO() });
      setConfirmWipe(false);
      setMessage(
        isHindi
          ? `${deletedCases} केस इस फ़ोन से हटा दिए गए और फ़ोन लॉक हो गया।`
          : `${deletedCases} case${deletedCases === 1 ? "" : "s"} deleted from this phone and the phone is now locked.`,
      );
      if (locked !== null) setState(locked);
    } catch {
      setError(isHindi ? "डेटा हट नहीं सका। कुछ भी नहीं बदला।" : "Delete failed. Nothing was removed.");
    } finally {
      setBusy(false);
    }
  };

  const saveCaregiverProxy = () => {
    if (state === null || state.session.activeSubjectId === null) return;
    if (caregiverCode.trim() === "" || !caregiverExplicitReady(caregiverExplicit, caregiverGranted)) {
      setCaregiverStatus(isHindi ? "सभी सहमति बॉक्स और कोड भरें।" : "Enter a caregiver code and tick both explicit consent boxes.");
      return;
    }
    const subjectId = state.session.activeSubjectId;
    const caregiverId = subjectRefForCode(caregiverCode.trim());
    const atISO = nowISO();
    const consent = CaregiverProxyConsent.parse({
      consentId: createUuidV4(),
      caregiverId,
      subjectId,
      scope: "care_proxy",
      explicitConsent: true,
      grantedBySubject: true,
      grantedAtISO: atISO,
    });
    const decision = evaluateCaregiverProxy(consent, { caregiverId, subjectId, atISO });
    if (!decision.allowed) {
      setCaregiverStatus(isHindi ? "सहमति मंज़ूर नहीं हुई।" : "Caregiver consent was not accepted.");
      return;
    }
    appendSharedDeviceAudit(storage, {
      action: "caregiver_proxy_consent",
      actorRef: subjectId,
      atISO,
      metadata: { explicit: true, granted_by_subject: true, caregiver_scope: true },
    });
    setCaregiverStatus(isHindi ? "देखभाल करने वाले की सहमति सेव हो गई।" : "Caregiver proxy saved with your explicit consent.");
    setCaregiverCode("");
    setCaregiverExplicit(false);
    setCaregiverGranted(false);
  };

  const saveMinorConsent = () => {
    if (state === null || state.session.activeSubjectId === null) return;
    if (minorCode.trim() === "" || minorDob === "" || !guardianConsent || !minorAssent || !minorExplicit) {
      setMinorStatus(isHindi ? "बच्चे का कोड, जन्म तिथि और तीनों सहमति बॉक्स भरें।" : "Enter the child's code, date of birth and all three consent boxes.");
      return;
    }
    const guardianId = state.session.activeSubjectId;
    const minorId = subjectRefForCode(minorCode.trim());
    const atISO = nowISO();
    const consent = MinorConsent.safeParse({
      consentId: createUuidV4(),
      subjectId: minorId,
      guardianId,
      dateOfBirth: minorDob,
      guardianConsent: true,
      minorAssent: true,
      explicitConsent: true,
      recordedAtISO: atISO,
    });
    if (!consent.success) {
      setMinorStatus(isHindi ? "जन्म तिथि YYYY-MM-DD में भरें।" : "Enter the date of birth as YYYY-MM-DD.");
      return;
    }
    const decision = evaluateMinorConsent(consent.data, { guardianId, subjectId: minorId, atISO });
    if (!decision.allowed) {
      setMinorStatus(
        decision.reason === "adult_self_only"
          ? isHindi
            ? "18 वर्ष पूरे होने पर अभिभावक की सहमति समाप्त हो गई है।"
            : "At 18, guardian consent has ended; this person manages their own record."
          : isHindi
            ? "अभिभावक की सहमति मंज़ूर नहीं हुई।"
            : "Guardian consent was not accepted.",
      );
      return;
    }
    appendSharedDeviceAudit(storage, {
      action: "minor_guardian_consent",
      actorRef: guardianId,
      atISO,
      metadata: { explicit: true, guardian_consent: true, minor_assent: true },
    });
    setMinorStatus(isHindi ? "अभिभावक की सहमति सेव हो गई।" : "Guardian consent saved for this minor.");
    setMinorCode("");
    setMinorDob("");
    setGuardianConsent(false);
    setMinorAssent(false);
    setMinorExplicit(false);
  };

  if (state === null) {
    return (
      <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6" aria-labelledby="shared-device-heading">
        <header className="grid gap-2">
          <h1 id="shared-device-heading" className="text-3xl font-semibold">
            {isHindi ? "साझा फ़ोन" : "Shared phone"}
          </h1>
          <p className="text-base text-muted-foreground">
            {isHindi
              ? "एक ही फ़ोन कई मरीज़ों के लिए। हर मरीज़ का डेटा अलग और लॉक होता है।"
              : "One phone, several patients. Each patient's records stay in a separate locked space on this device."}
          </p>
        </header>
        <section aria-labelledby="setup-heading" className="grid gap-4 rounded-2xl border border-border bg-card p-5 shadow-soft">
          <h2 id="setup-heading" className="text-xl font-semibold">
            {isHindi ? "फ़ोन तैयार करें" : "Set up this phone"}
          </h2>
          <label htmlFor="device-label" className="grid gap-1 text-base font-medium">
            <span>{isHindi ? "फ़ोन का नाम" : "Phone label"}</span>
            <input
              id="device-label"
              value={label}
              onChange={(event) => setLabel(event.target.value)}
              className="min-h-14 rounded-lg border border-input bg-background px-3 text-base"
            />
          </label>
          <label htmlFor="first-patient-code" className="grid gap-1 text-base font-medium">
            <span>{isHindi ? "पहले मरीज़ का कोड (नाम नहीं)" : "First patient code (not a name)"}</span>
            <input
              id="first-patient-code"
              value={subjectCode}
              onChange={(event) => setSubjectCode(event.target.value)}
              autoComplete="off"
              className="min-h-14 rounded-lg border border-input bg-background px-3 text-base"
            />
          </label>
          {error !== "" ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
          <Button onClick={start} className="w-full sm:w-fit">
            {isHindi ? "साझा फ़ोन शुरू करें" : "Start shared phone"}
          </Button>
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

  return (
    <main className="mx-auto flex w-full max-w-2xl flex-col gap-6 p-6" aria-labelledby="shared-device-active-heading">
      <header className="grid gap-2">
        <h1 id="shared-device-active-heading" className="text-3xl font-semibold">
          {isHindi ? "साझा फ़ोन चालू है" : "Shared phone is on"}
        </h1>
        <p className="text-base text-muted-foreground">
          {isHindi
            ? `फ़ोन: ${state.profile.label}। एक मरीज़ साइन इन है; उनका डेटा अलग रखा गया है।`
            : `Device: ${state.profile.label}. One patient is signed in; their records are kept separate from every other patient.`}
        </p>
      </header>

      <section aria-labelledby="session-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="session-heading" className="text-xl font-semibold">
          {isHindi ? "सत्र" : "Session"}
        </h2>
        <p className="text-sm text-muted-foreground">
          {isHindi
            ? "फ़ोन लॉक करने पर मरीज़ का डेटा तुरंत छिप जाता है और अगले मरीज़ को फ़ोन दिया जा सकता है।"
            : "Locking hides this patient's records immediately so the phone can be handed to the next patient."}
        </p>
        <Button onClick={lock} className="w-full sm:w-fit">
          {isHindi ? "फ़ोन लॉक करें" : "Lock phone"}
        </Button>
      </section>

      <section aria-labelledby="data-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="data-heading" className="text-xl font-semibold">
          {isHindi ? "इस मरीज़ का डेटा" : "This patient's data"}
        </h2>
        <div className="flex flex-wrap gap-3">
          <Button variant="outline" onClick={() => void exportMine()} disabled={busy}>
            {isHindi ? "मेरा डेटा डाउनलोड करें" : "Export my data"}
          </Button>
          {confirmWipe ? (
            <>
              <Button variant="destructive" onClick={() => void wipeMine()} disabled={busy}>
                {isHindi ? "हाँ, इस मरीज़ का डेटा मिटाएँ" : "Yes, delete this patient's data"}
              </Button>
              <Button variant="ghost" onClick={() => setConfirmWipe(false)} disabled={busy}>
                {isHindi ? "रद्द करें" : "Cancel"}
              </Button>
            </>
          ) : (
            <Button variant="ghost" onClick={() => setConfirmWipe(true)} disabled={busy}>
              {isHindi ? "इस मरीज़ का डेटा मिटाएँ" : "Delete this patient's data"}
            </Button>
          )}
        </div>
        {confirmWipe ? (
          <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-3 text-sm">
            {isHindi
              ? "इससे केवल इस मरीज़ के केस और रिकॉर्डिंग इस फ़ोन से हटेंगे; दूसरे मरीज़ों का डेटा नहीं छूएगा।"
              : "This removes only this patient's cases and recordings from this phone. Other patients' data is untouched."}
          </p>
        ) : null}
        {error !== "" ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{message}</p>
      </section>

      <section aria-labelledby="caregiver-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="caregiver-heading" className="text-xl font-semibold">
          {isHindi ? "देखभाल करने वाले की सहमति" : "Caregiver proxy consent"}
        </h2>
        <label htmlFor="caregiver-code" className="grid gap-1 text-base font-medium">
          <span>{isHindi ? "देखभाल करने वाले का कोड" : "Caregiver code"}</span>
          <input
            id="caregiver-code"
            value={caregiverCode}
            onChange={(event) => setCaregiverCode(event.target.value)}
            autoComplete="off"
            className="min-h-14 rounded-lg border border-input bg-background px-3 text-base"
          />
        </label>
        <label className="flex min-h-14 items-center gap-3 text-sm">
          <input type="checkbox" checked={caregiverExplicit} onChange={(event) => setCaregiverExplicit(event.target.checked)} />
          <span>{isHindi ? "मैं साफ़ शब्दों में सहमति देता/देती हूँ" : "I give explicit consent for this caregiver to act as my proxy"}</span>
        </label>
        <label className="flex min-h-14 items-center gap-3 text-sm">
          <input type="checkbox" checked={caregiverGranted} onChange={(event) => setCaregiverGranted(event.target.checked)} />
          <span>{isHindi ? "यह सहमति मैंने खुद दी है" : "I am the patient and I am granting this consent myself"}</span>
        </label>
        <Button onClick={saveCaregiverProxy} className="w-full sm:w-fit">
          {isHindi ? "सहमति सेव करें" : "Save caregiver consent"}
        </Button>
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{caregiverStatus}</p>
      </section>

      <section aria-labelledby="minor-heading" className="grid gap-3 rounded-2xl border border-border bg-card p-5 shadow-soft">
        <h2 id="minor-heading" className="text-xl font-semibold">
          {isHindi ? "नाबालिग की अभिभावक सहमति" : "Minor guardian consent"}
        </h2>
        <label htmlFor="minor-code" className="grid gap-1 text-base font-medium">
          <span>{isHindi ? "बच्चे का कोड" : "Child's code"}</span>
          <input
            id="minor-code"
            value={minorCode}
            onChange={(event) => setMinorCode(event.target.value)}
            autoComplete="off"
            className="min-h-14 rounded-lg border border-input bg-background px-3 text-base"
          />
        </label>
        <label htmlFor="minor-dob" className="grid gap-1 text-base font-medium">
          <span>{isHindi ? "जन्म तिथि (YYYY-MM-DD)" : "Date of birth (YYYY-MM-DD)"}</span>
          <input
            id="minor-dob"
            value={minorDob}
            onChange={(event) => setMinorDob(event.target.value)}
            placeholder="2015-06-01"
            className="min-h-14 rounded-lg border border-input bg-background px-3 text-base"
          />
        </label>
        <label className="flex min-h-14 items-center gap-3 text-sm">
          <input type="checkbox" checked={guardianConsent} onChange={(event) => setGuardianConsent(event.target.checked)} />
          <span>{isHindi ? "मैं अभिभावक हूँ और सहमति देता/देती हूँ" : "I am the guardian and I consent explicitly"}</span>
        </label>
        <label className="flex min-h-14 items-center gap-3 text-sm">
          <input type="checkbox" checked={minorAssent} onChange={(event) => setMinorAssent(event.target.checked)} />
          <span>{isHindi ? "बच्चे ने भी हामी भरी" : "The child assented to this"}</span>
        </label>
        <label className="flex min-h-14 items-center gap-3 text-sm">
          <input type="checkbox" checked={minorExplicit} onChange={(event) => setMinorExplicit(event.target.checked)} />
          <span>{isHindi ? "यह सहमति साफ़ शब्दों में दी गई" : "This consent is explicit and recorded"}</span>
        </label>
        <Button onClick={saveMinorConsent} className="w-full sm:w-fit">
          {isHindi ? "अभिभावक सहमति सेव करें" : "Save guardian consent"}
        </Button>
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground">{minorStatus}</p>
      </section>

      <p className="text-sm text-muted-foreground">
        <Link href={routePath("settings")} className="font-medium text-primary underline-offset-4 hover:underline">
          {isHindi ? "सेटिंग्स पर वापस जाएँ" : "Back to settings"}
        </Link>
      </p>
    </main>
  );
}

function caregiverExplicitReady(explicit: boolean, granted: boolean): boolean {
  return explicit && granted;
}
