import { useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import "./strings";
import { EmergencyScreen } from "@/emergency/EmergencyScreen";
import { VoiceOrb, type VoiceOrbState } from "@/voice/VoiceOrb";
import { RAMESH_DEMO_CONTEXT, type PatientContext } from "./fixture";
import {
  createInitialState,
  dueMedication,
  lowStockMedication,
  matchEmergencyKeyword,
  reduceCheckIn,
  type CheckInEvent,
  type CheckInOptIns,
  type CheckInPhase,
  type CheckInState,
  type MedAnswer,
} from "./flow";
import { MemoryCheckInStore, type CheckInStore } from "./store";
import { confirmStock, scheduleForMed } from "./stock";
import {
  MockPharmacyPartner,
  type DraftOrder,
  type PharmacyPartner,
  type SubstitutionProposal,
} from "./partner";
import { buildUpiIntent, inrAmountString, triggerPaymentUi } from "./payment";

/**
 * Warm check-in session screen (Asha-style PR1, synthetic demo only).
 *
 * One short spoken-style line per turn (the speech bubble is the exact
 * text a future TTS wiring speaks via `onSpeakLine` — no engine in this
 * PR; taps standing in for speech are labelled VOICE-SIMULATED). The
 * screen never dials, never connects a call, and never shows a real
 * payment sheet: booking and payment end in labelled demo states.
 */

export interface CheckInScreenProps {
  readonly context?: PatientContext;
  readonly store?: CheckInStore;
  readonly text: (key: string) => string;
  readonly lang?: string;
  /** TTS stub: called with each turn's spoken line. No engine in this PR. */
  readonly onSpeakLine?: (line: string) => void;
  /**
   * PH1 stock-update stub (voice/tap): called with the due med id + confirmed
   * doses when a stock chip is tapped. A future voice path ("6 bachi hain")
   * fills the same confirmStock(patient) route instead of the chips.
   */
  readonly onStockUpdateTap?: (medId: string, dosesRemaining: number) => void;
  /**
   * PH2: pharmacy partner adapter (mock injected in tests/demo). Drafts are
   * created through this interface; amounts shown come from its response
   * only. Defaults to the deterministic in-memory mock catalogue.
   */
  readonly pharmacyPartner?: PharmacyPartner;
  readonly initialPhase?: CheckInPhase;
  readonly nowISO?: string;
}

const buttonClass = "inline-flex min-h-14 min-w-14 items-center justify-center rounded-xl border px-5 text-base font-semibold";

/**
 * PH2 substitution card (plain words). Rendered while the partner draft is
 * `substitution_pending`; the payment actions stay hidden behind it in the
 * flow reducer. Accept = swap to the proposed substitute at its price;
 * Remove = drop that item (total re-mirrors; all-removed cancels).
 */
export function SubstitutionCard(props: {
  readonly proposal: SubstitutionProposal;
  readonly originalLabel: string;
  readonly text: (key: string) => string;
  readonly onAccept: (medId: string) => void;
  readonly onRemove: (medId: string) => void;
}): React.JSX.Element {
  const { proposal, originalLabel, text } = props;
  const delta = `${proposal.deltaInr >= 0 ? "+" : "-"}₹${Math.abs(proposal.deltaInr)}`;
  return (
    <div className="grid gap-3 rounded-xl border p-4" data-testid="substitution-card">
      <p className="font-semibold">{`${originalLabel} ${text("checkin.pharmacy.substitutionNotAvailable")}.`}</p>
      <p>
        {`${text("checkin.pharmacy.substitutionInstead")} ${proposal.substituteLabel} (${delta})`}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonClass}
          data-testid="substitution-accept"
          onClick={() => props.onAccept(proposal.originalMedId)}
        >
          {text("checkin.pharmacy.substitutionAccept")}
        </button>
        <button
          type="button"
          className={buttonClass}
          data-testid="substitution-remove"
          onClick={() => props.onRemove(proposal.originalMedId)}
        >
          {text("checkin.pharmacy.substitutionRemove")}
        </button>
      </div>
    </div>
  );
}

/**
 * PH3 payment sheet mirror: exact items + payee + amount from the partner
 * response (never client input), COD toggle, patient-tap Pay → UPI intent
 * anchor, and the "Maine payment kar diya" check-status poll. Rendering
 * this mirror is what binds the tap: `triggerPaymentUi` refuses if the
 * mirrored amount no longer matches the order total.
 */
export function PaymentSheetMirror(props: {
  readonly draft: DraftOrder;
  readonly text: (key: string) => string;
  readonly intentUrl: string | null;
  readonly codSelected: boolean;
  readonly pendingNote: boolean;
  readonly failedNote: boolean;
  readonly onToggleCod: () => void;
  readonly onPay: () => void;
  readonly onCheckStatus: () => void;
}): React.JSX.Element {
  const { draft, text } = props;
  const itemsLabel = draft.items.map((i) => i.label).join(", ");
  const payeeName = draft.payee?.pn ?? "Mock Pharmacy (demo)";
  return (
    <div className="grid gap-3">
      <p data-testid="payment-mirror" className="rounded-xl border px-4 py-3">
        {`${itemsLabel} · ${text("checkin.pharmacy.payee")}: ${payeeName} · ₹${draft.amountInr}`}
      </p>
      {draft.state === "confirmed_cod" ? (
        <p data-testid="payment-cod">{text("checkin.pharmacy.codConfirmed")}</p>
      ) : null}
      {props.failedNote ? (
        <p data-testid="payment-failed">{text("checkin.pharmacy.paymentFailed")}</p>
      ) : null}
      {props.pendingNote ? (
        <p data-testid="payment-pending">{text("checkin.pharmacy.paymentPending")}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={buttonClass}
          aria-pressed={props.codSelected}
          data-testid="cod-toggle"
          onClick={props.onToggleCod}
        >
          {text("checkin.pharmacy.cod")}
        </button>
        {props.intentUrl === null && draft.state !== "confirmed_cod" ? (
          <button type="button" className={buttonClass} data-testid="payment-pay" onClick={props.onPay}>
            {text("checkin.pharmacy.payDemo")}
          </button>
        ) : null}
      </div>
      {props.intentUrl !== null ? (
        <div className="grid gap-2">
          <a
            className={buttonClass}
            data-testid="upi-intent-link"
            href={props.intentUrl}
            target="_self"
            rel="noreferrer"
          >
            {text("checkin.pharmacy.openUpiApp")}
          </a>
          <button
            type="button"
            className={buttonClass}
            data-testid="payment-check-status"
            onClick={props.onCheckStatus}
          >
            {text("checkin.pharmacy.iPaidCheck")}
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function CheckInScreen(props: CheckInScreenProps): React.JSX.Element {
  const context = props.context ?? RAMESH_DEMO_CONTEXT;
  const text = props.text;
  const defaultStoreRef = useRef<CheckInStore | null>(null);
  if (defaultStoreRef.current === null && props.store === undefined) {
    defaultStoreRef.current = new MemoryCheckInStore();
  }
  const store = props.store ?? defaultStoreRef.current!;
  const nowISO = (): string => props.nowISO ?? new Date().toISOString();

  const partnerRef = useRef<PharmacyPartner | null>(null);
  if (partnerRef.current === null) {
    partnerRef.current = props.pharmacyPartner ?? new MockPharmacyPartner();
  }
  const partner = partnerRef.current;

  const [state, setState] = useState<CheckInState>(() => createInitialState(context, props.initialPhase));
  const [partnerDraft, setPartnerDraft] = useState<DraftOrder | null>(null);
  const [partnerRefused, setPartnerRefused] = useState(false);
  const [codSelected, setCodSelected] = useState(false);
  const [intentUrl, setIntentUrl] = useState<string | null>(null);
  const [paymentPendingNote, setPaymentPendingNote] = useState(false);
  const [paymentFailedNote, setPaymentFailedNote] = useState(false);
  const draftAttemptedFor = useRef<string | null>(null);
  const [draftText, setDraftText] = useState("");
  const [voiceSim, setVoiceSim] = useState(false);
  const [reportIndex, setReportIndex] = useState(0);

  const dispatch = (event: CheckInEvent): void => {
    setState((current) => reduceCheckIn(current, event, context));
  };

  const dueMed = dueMedication(context);
  const lowMed = lowStockMedication(context, state.medStocks);

  const reportLines = useMemo<readonly string[]>(() => {
    const findings = context.latestReport.findings.map((finding) => finding.label);
    return state.anxious ? [text("checkin.report.calm"), ...findings] : findings;
  }, [context, state.anxious, text]);

  const line = (() => {
    switch (state.phase) {
      case "background":
        return `${context.greetingPref}! ${text("checkin.opening.ask")}`;
      case "opening":
        return text("checkin.opening.ask");
      case "medCheck":
        return dueMed !== undefined
          ? `${dueMed.name}: ${dueMed.instruction}. ${text("checkin.med.question")}`
          : text("checkin.opening.ask");
      case "report":
        return reportLines[reportIndex] ?? text("checkin.opening.ask");
      case "booking":
        return text("checkin.report.doctorPrompt");
      case "emergency":
        return "";
      default:
        return "";
    }
  })();

  useEffect(() => {
    if (line !== "") props.onSpeakLine?.(line);
  }, [line, props.onSpeakLine]);

  // PH2: create the partner draft once when the pharmacy phase is entered.
  // A refused draft (e.g. unavailable item with no substitute) lands in the
  // plain cancelled branch with the refusal line — never a silent drop.
  useEffect(() => {
    if (state.phase !== "pharmacy" || lowMed === undefined || partnerDraft !== null) return;
    if (draftAttemptedFor.current === lowMed.id) return;
    draftAttemptedFor.current = lowMed.id;
    try {
      const draft = partner.createDraftOrder({
        items: [{ medId: lowMed.id, label: lowMed.name, qty: 1 }],
        addressId: "home",
      });
      setPartnerDraft(draft);
      store.recordPharmacyEvent({ kind: "draft_created", atISO: nowISO() });
      if (draft.state === "substitution_pending") {
        store.recordPharmacyEvent({ kind: "substitution_pending", atISO: nowISO() });
        dispatch({ type: "SUBSTITUTION_PENDING" });
      }
    } catch {
      setPartnerRefused(true);
      dispatch({ type: "CANCEL_PHARMACY" });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state.phase, lowMed?.id]);

  const resolveSubstitution = (accept: boolean, medId: string): void => {
    if (partnerDraft === null) return;
    const next = partner.confirmSubstitution(partnerDraft.orderId, accept, medId);
    setPartnerDraft(next);
    store.recordPharmacyEvent({
      kind: accept ? "substitution_accepted" : "substitution_rejected",
      atISO: nowISO(),
    });
    if (next.state === "cancelled") dispatch({ type: "SUBSTITUTION_CANCELLED" });
    else if (next.state === "draft") dispatch({ type: "SUBSTITUTION_RESOLVED" });
    // still substitution_pending (other proposals open): stay pending, no dispatch
  };

  const submitSymptom = (raw: string): void => {
    const symptom = raw.trim();
    if (symptom === "") return;
    const atISO = nowISO();
    store.logSymptom({ text: symptom, atISO });
    if (matchEmergencyKeyword(symptom, context)) {
      store.escalate({ reasonText: symptom, atISO });
    }
    setDraftText("");
    dispatch({ type: "SYMPTOM", text: symptom });
  };

  const answerMed = (answer: MedAnswer): void => {
    if (dueMed !== undefined) {
      store.logMedStatus({ medId: dueMed.id, status: answer, atISO: nowISO() });
    }
    dispatch({ type: "MED_ANSWER", answer });
  };

  const confirmStockChip = (days: number): void => {
    if (dueMed === undefined) return;
    const dosesRemaining = days * scheduleForMed(dueMed).dosesPerDay;
    props.onStockUpdateTap?.(dueMed.id, dosesRemaining);
    const stock = confirmStock(dueMed.id, dosesRemaining, "patient", undefined, nowISO());
    store.setMedStock(stock);
    dispatch({ type: "STOCK_CONFIRMED", stock });
  };

  const handlePayTap = (): void => {
    if (partnerDraft === null) return;
    if (codSelected) {
      const next = partner.chooseCod(partnerDraft.orderId);
      setPartnerDraft(next);
      store.recordPharmacyEvent({ kind: "cod_confirmed", atISO: nowISO() });
      dispatch({ type: "PAY_DEMO" });
      return;
    }
    const next = triggerPaymentUi(partner, partnerDraft.orderId, partnerDraft.amountInr);
    setPartnerDraft(next);
    const payee = next.payee ?? { pa: "mockpharmacy@okmock", pn: "Mock Pharmacy (demo)" };
    setIntentUrl(
      buildUpiIntent({
        pa: payee.pa,
        pn: payee.pn,
        am: inrAmountString(next.amountInr),
        cu: "INR",
        tr: next.orderId,
        tn: "Sancho demo order",
      }),
    );
    store.recordPharmacyEvent({ kind: "payment_intent_created", atISO: nowISO() });
  };

  const handleCheckStatus = (): void => {
    if (partnerDraft === null) return;
    const next = partner.checkPaymentStatus(partnerDraft.orderId);
    setPartnerDraft(next);
    if (next.state === "confirmed") {
      store.recordPharmacyEvent({ kind: "payment_confirmed", atISO: nowISO() });
      setPaymentPendingNote(false);
      dispatch({ type: "PAY_DEMO" });
    } else if (next.state === "failed" || next.state === "expired") {
      setPaymentPendingNote(false);
      setPaymentFailedNote(true);
    } else {
      // App return / poll alone never confirms — honest pending state.
      setPaymentPendingNote(true);
    }
  };

  const leaveBooking = (event: CheckInEvent): void => {
    dispatch(event);
    if (lowMed !== undefined) {
      store.recordPharmacyEvent({ kind: "draft_created", atISO: nowISO() });
    }
  };

  const confirmBooking = (): void => {
    if (state.selectedSlotId === undefined) return;
    store.bookDemo({ slotId: state.selectedSlotId, atISO: nowISO() });
    leaveBooking({ type: "CONFIRM_BOOKING" });
  };

  const toggleOptIn = (key: keyof CheckInOptIns): void => {
    const next = { ...state.optIns, [key]: !state.optIns[key] };
    store.setOptIns({ optIns: next, atISO: nowISO() });
    dispatch({ type: "SET_OPTIN", key, value: !state.optIns[key] });
  };

  if (state.phase === "emergency") {
    return (
      <EmergencyScreen
        reason={state.symptomText}
        onBack={() => dispatch({ type: "RESET" })}
      />
    );
  }

  const orbState: VoiceOrbState = voiceSim ? "listening" : state.phase === "opening" ? "idle" : "speaking";
  const selectedSlot = context.slots.find((slot) => slot.id === state.selectedSlotId);

  return (
    <section className="mx-auto grid w-full max-w-xl gap-4 p-4" data-testid="checkin-screen" data-phase={state.phase}>
      <p data-testid="checkin-synthetic-label" className="w-fit rounded-full border px-3 py-1 text-xs font-semibold">
        SYNTHETIC DEMO DATA
      </p>

      {state.phase === "done" ? (
        <>
          <p data-testid="checkin-line" className="text-xl font-semibold">
            {state.well ? text("checkin.well.close") : text("checkin.consent.saved")}
          </p>
          {state.bookedSlotId != null ? (
            <p data-testid="booking-booked">{text("checkin.booking.booked")}</p>
          ) : null}
        </>
      ) : (
        <>
          <p data-testid="checkin-line" className="rounded-2xl border bg-card px-4 py-3 text-lg">
            {line}
          </p>
          <VoiceOrb
            state={orbState}
            level={null}
            stillLevelHint={text("voice.stillLevelHint")}
            stateLabel={text("checkin.voiceSimulated")}
          />
          <p data-testid="voice-simulated-label" className="text-xs font-semibold">
            {text("checkin.voiceSimulated")}
          </p>
        </>
      )}

      {state.phase === "background" ? (
        <button
          type="button"
          className={buttonClass}
          onClick={() => dispatch({ type: "START" })}
        >
          {text("checkin.start")}
        </button>
      ) : null}

      {state.phase === "opening" ? (
        <div className="grid gap-3">
          <div className="flex flex-wrap gap-2">
            {context.symptomChips.map((chip) => (
              <button
                key={chip}
                type="button"
                className={buttonClass}
                onClick={() => submitSymptom(chip)}
              >
                {chip}
              </button>
            ))}
          </div>
          <label className="grid gap-1 text-sm font-medium">
            <span>{text("checkin.opening.ask")}</span>
            <input
              value={draftText}
              onChange={(event) => setDraftText(event.target.value)}
              className="min-h-14 rounded-xl border px-4 text-base"
              data-testid="symptom-input"
            />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={buttonClass} onClick={() => submitSymptom(draftText)}>
              {text("checkin.continue")}
            </button>
            <button
              type="button"
              className={buttonClass}
              aria-pressed={voiceSim}
              data-testid="voice-stub-button"
              onClick={() => setVoiceSim((current) => !current)}
            >
              {text("checkin.voiceSimulated")}
            </button>
          </div>
        </div>
      ) : null}

      {state.phase === "medCheck" && dueMed !== undefined ? (
        <div className="grid gap-3">
          <div className="flex flex-wrap gap-2">
            <button type="button" className={buttonClass} onClick={() => answerMed("taken")}>
              {text("checkin.med.taken")}
            </button>
            <button type="button" className={buttonClass} onClick={() => answerMed("will_take")}>
              {text("checkin.med.willTake")}
            </button>
            <button type="button" className={buttonClass} onClick={() => answerMed("not_taken")}>
              {text("checkin.med.notTaken")}
            </button>
          </div>
          <p className="text-base font-semibold">{text("checkin.stock.question")}</p>
          <div className="flex flex-wrap gap-2">
            {(
              [
                [1, "checkin.stock.chip1"],
                [2, "checkin.stock.chip2"],
                [3, "checkin.stock.chip3"],
                [7, "checkin.stock.chipWeek"],
                [30, "checkin.stock.chipMonth"],
              ] as const
            ).map(([days, labelKey]) => {
              const doses = days * scheduleForMed(dueMed).dosesPerDay;
              const current = state.medStocks.find((s) => s.medId === dueMed.id);
              return (
                <button
                  key={labelKey}
                  type="button"
                  className={buttonClass}
                  aria-pressed={current?.dosesRemaining === doses}
                  data-testid={`stock-chip-${days}`}
                  onClick={() => confirmStockChip(days)}
                >
                  {text(labelKey)}
                </button>
              );
            })}
          </div>
        </div>
      ) : null}

      {state.phase === "report" ? (
        <div className="grid gap-3">
          {reportIndex < reportLines.length - 1 ? (
            <button
              type="button"
              className={buttonClass}
              onClick={() => setReportIndex((index) => index + 1)}
            >
              {text("checkin.report.next")}
            </button>
          ) : (
            <>
              <p>{text("checkin.report.doctorPrompt")}</p>
              <button type="button" className={buttonClass} onClick={() => dispatch({ type: "REPORT_DONE" })}>
                {text("checkin.continue")}
              </button>
            </>
          )}
        </div>
      ) : null}

      {state.phase === "booking" ? (
        <div className="grid gap-3">
          <p data-testid="booking-doctor-chip" className="w-fit rounded-full border px-3 py-1 text-sm font-semibold">
            {context.assignedDoctor}
          </p>
          {context.slots.map((slot) => (
            <button
              key={slot.id}
              type="button"
              className={buttonClass}
              aria-pressed={state.selectedSlotId === slot.id}
              data-slot-id={slot.id}
              onClick={() => dispatch({ type: "SELECT_SLOT", slotId: slot.id })}
            >
              {slot.label}
            </button>
          ))}
          {selectedSlot !== undefined ? (
            <>
              <p data-testid="booking-mirror" className="rounded-xl border px-4 py-3">
                {`${text("checkin.booking.mirrorPrefix")} ${selectedSlot.label} — ${context.assignedDoctor}`}
              </p>
              <button type="button" className={buttonClass} onClick={confirmBooking}>
                {text("checkin.booking.confirm")}
              </button>
            </>
          ) : null}
          <button type="button" className={buttonClass} onClick={() => leaveBooking({ type: "SKIP_BOOKING" })}>
            {text("checkin.booking.skip")}
          </button>
        </div>
      ) : null}

      {state.bookedSlotId != null && state.phase !== "booking" && state.phase !== "done" ? (
        <p data-testid="booking-booked-later">{text("checkin.booking.booked")}</p>
      ) : null}

      {state.phase === "pharmacy" && lowMed !== undefined ? (
        <div className="grid gap-3 rounded-xl border p-4">
          <p data-testid="pharmacy-draft">
            {partnerDraft !== null
              ? `${partnerDraft.items[0]?.label ?? lowMed.name} · ${partnerDraft.etaLabel} · ${text("checkin.pharmacy.amountDemo")}: ₹${partnerDraft.amountInr}`
              : `${lowMed.name} · ${context.pharmacyEtaLabel} · ${context.pharmacyAmountLabel}`}
          </p>
          {partnerRefused ? (
            <p data-testid="pharmacy-refused">{text("checkin.pharmacy.refused")}</p>
          ) : null}
          {partnerDraft?.state === "substitution_pending" &&
          (partnerDraft.substitutions?.length ?? 0) > 0 ? (
            <SubstitutionCard
              proposal={partnerDraft.substitutions![0]!}
              originalLabel={
                partnerDraft.items.find((i) => i.medId === partnerDraft.substitutions![0]!.originalMedId)?.label ??
                lowMed.name
              }
              text={text}
              onAccept={(medId) => resolveSubstitution(true, medId)}
              onRemove={(medId) => resolveSubstitution(false, medId)}
            />
          ) : null}
          {state.pharmacyState === "draft" ? (
            <button
              type="button"
              className={buttonClass}
              onClick={() => {
                store.recordPharmacyEvent({ kind: "payment_opened", atISO: nowISO() });
                dispatch({ type: "OPEN_PAYMENT" });
              }}
            >
              {text("checkin.pharmacy.openPayment")}
            </button>
          ) : null}
          {state.pharmacyState === "payment" ? (
            <>
              <p data-testid="payment-sheet">{text("checkin.pharmacy.demoNote")}</p>
              {partnerDraft !== null ? (
                <PaymentSheetMirror
                  draft={partnerDraft}
                  text={text}
                  intentUrl={intentUrl}
                  codSelected={codSelected}
                  pendingNote={paymentPendingNote}
                  failedNote={paymentFailedNote}
                  onToggleCod={() => setCodSelected((v) => !v)}
                  onPay={handlePayTap}
                  onCheckStatus={handleCheckStatus}
                />
              ) : null}
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={buttonClass}
                  onClick={() => {
                    if (partnerDraft !== null) partner.cancelDraft(partnerDraft.orderId);
                    store.recordPharmacyEvent({ kind: "cancelled", atISO: nowISO() });
                    dispatch({ type: "CANCEL_PHARMACY" });
                  }}
                >
                  {text("checkin.pharmacy.cancel")}
                </button>
                {partnerDraft === null ? (
                  <button
                    type="button"
                    className={buttonClass}
                    onClick={() => {
                      store.recordPharmacyEvent({ kind: "placed_demo", atISO: nowISO() });
                      dispatch({ type: "PAY_DEMO" });
                    }}
                  >
                    {text("checkin.pharmacy.payDemo")}
                  </button>
                ) : null}
              </div>
            </>
          ) : null}
          {state.pharmacyState === "placed" ? (
            <>
              <p data-testid="pharmacy-placed">{text("checkin.pharmacy.placed")}</p>
              <button type="button" className={buttonClass} onClick={() => dispatch({ type: "PHARMACY_DONE" })}>
                {text("checkin.continue")}
              </button>
            </>
          ) : null}
          {state.pharmacyState === "cancelled" ? (
            <>
              <p data-testid="pharmacy-cancelled">{text("checkin.pharmacy.cancelled")}</p>
              <button type="button" className={buttonClass} onClick={() => dispatch({ type: "PHARMACY_DONE" })}>
                {text("checkin.continue")}
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {state.phase === "consent" ? (
        <div className="grid gap-3">
          {(
            [
              ["research", "checkin.consent.research"],
              ["secondOpinion", "checkin.consent.secondOpinion"],
              ["family", "checkin.consent.family"],
            ] as const
          ).map(([key, labelKey]) => (
            <button
              key={key}
              type="button"
              className={buttonClass}
              aria-pressed={state.optIns[key]}
              data-optin={key}
              onClick={() => toggleOptIn(key)}
            >
              {text(labelKey)}: {state.optIns[key] ? "ON" : "OFF"}
            </button>
          ))}
          <button type="button" className={buttonClass} onClick={() => dispatch({ type: "FINISH" })}>
            {text("checkin.continue")}
          </button>
        </div>
      ) : null}

    </section>
  );
}
