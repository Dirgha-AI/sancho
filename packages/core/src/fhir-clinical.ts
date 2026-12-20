import type { FhirResource } from "./fhir.js";
import {
  HL7_TERMINOLOGY_PREFIX,
  SANCHO_SYSTEM_PREFIX,
  UCUM_SYSTEM,
} from "./fhir-registry.js";

/** Shared clinical domain inputs for the standalone FHIR R4 resource builders. */

export interface FhirCoding {
  readonly system: string;
  readonly code: string;
  readonly display?: string;
}

export interface EncounterInput {
  readonly id: string;
  readonly status: "planned" | "arrived" | "triaged" | "in-progress" | "onleave" | "finished" | "cancelled" | "entered-in-error" | "unknown";
  readonly classCode?: string;
  readonly classDisplay?: string;
  readonly typeText?: string;
  readonly subjectReference: string;
  readonly periodStart?: string;
  readonly periodEnd?: string;
  readonly reasonText?: string;
  readonly participantDisplay?: string;
  readonly serviceProviderDisplay?: string;
}

export interface ConditionInput {
  readonly id: string;
  readonly subjectReference: string;
  readonly codeText: string;
  readonly code?: FhirCoding;
  readonly clinicalStatus?: "active" | "recurrence" | "relapse" | "inactive" | "remission" | "resolved";
  readonly verificationStatus?: "unconfirmed" | "provisional" | "differential" | "confirmed" | "refuted" | "entered-in-error";
  readonly categoryText?: string;
  readonly onsetDateTime?: string;
  readonly recordedDate?: string;
  readonly encounterReference?: string;
  readonly note?: string;
}

export interface AllergyReactionInput {
  readonly manifestationText: string;
  readonly severity?: "mild" | "moderate" | "severe";
  readonly description?: string;
}

export interface AllergyIntoleranceInput {
  readonly id: string;
  readonly patientReference: string;
  readonly codeText: string;
  readonly code?: FhirCoding;
  readonly clinicalStatus?: "active" | "inactive" | "resolved";
  readonly verificationStatus?: "unconfirmed" | "confirmed" | "refuted" | "entered-in-error";
  readonly type?: "allergy" | "intolerance";
  readonly category?: readonly ("food" | "medication" | "environment" | "biologic")[];
  readonly criticality?: "low" | "high" | "unable-to-assess";
  readonly onsetDateTime?: string;
  readonly recordedDate?: string;
  readonly note?: string;
  readonly reaction?: readonly AllergyReactionInput[];
}

export interface ImmunizationProtocolInput {
  readonly series?: string;
  readonly doseNumberPositiveInt?: number;
  readonly targetDiseaseText?: string;
}

export interface ImmunizationInput {
  readonly id: string;
  readonly patientReference: string;
  readonly status: "completed" | "entered-in-error" | "not-done";
  readonly vaccineCodeText: string;
  readonly vaccineCode?: FhirCoding;
  readonly occurrenceDateTime: string;
  readonly encounterReference?: string;
  readonly lotNumber?: string;
  readonly expirationDate?: string;
  readonly siteText?: string;
  readonly routeText?: string;
  readonly doseQuantity?: { readonly value: number; readonly unit: string; readonly code: string };
  readonly performerDisplay?: string;
  readonly note?: string;
  readonly protocolApplied?: readonly ImmunizationProtocolInput[];
}

export interface DiagnosticReportInput {
  readonly id: string;
  readonly subjectReference: string;
  readonly status:
    | "registered"
    | "partial"
    | "preliminary"
    | "final"
    | "amended"
    | "corrected"
    | "appended"
    | "cancelled"
    | "entered-in-error"
    | "unknown";
  readonly codeText: string;
  readonly code?: FhirCoding;
  readonly categoryText?: string;
  readonly effectiveDateTime?: string;
  readonly issued?: string;
  readonly encounterReference?: string;
  readonly performerDisplay?: string;
  readonly resultReferences?: readonly string[];
  readonly conclusion?: string;
  readonly conclusionCodeText?: string;
}

function codeable(text: string, coding?: FhirCoding): Record<string, unknown> {
  return {
    ...(coding === undefined ? {} : { coding: [{ ...coding }] }),
    text,
  };
}

function coding(system: string, code: string, display?: string): Record<string, unknown> {
  return { system, code, ...(display === undefined ? {} : { display }) };
}

function concept(system: string, code: string, display?: string): Record<string, unknown> {
  return {
    coding: [coding(system, code, display)],
    text: display ?? code,
  };
}

export function toFhirEncounter(input: EncounterInput): FhirResource {
  return {
    resourceType: "Encounter",
    id: input.id,
    status: input.status,
    class: coding(
      `${HL7_TERMINOLOGY_PREFIX}v3-ActCode`,
      input.classCode ?? "AMB",
      input.classDisplay ?? "ambulatory",
    ),
    ...(input.typeText === undefined ? {} : { type: [{ text: input.typeText }] }),
    subject: { reference: input.subjectReference },
    ...(input.periodStart === undefined && input.periodEnd === undefined
      ? {}
      : {
          period: {
            ...(input.periodStart === undefined ? {} : { start: input.periodStart }),
            ...(input.periodEnd === undefined ? {} : { end: input.periodEnd }),
          },
        }),
    ...(input.reasonText === undefined ? {} : { reasonCode: [{ text: input.reasonText }] }),
    ...(input.participantDisplay === undefined
      ? {}
      : { participant: [{ individual: { display: input.participantDisplay } }] }),
    ...(input.serviceProviderDisplay === undefined
      ? {}
      : { serviceProvider: { display: input.serviceProviderDisplay } }),
  };
}

export function toFhirCondition(input: ConditionInput): FhirResource {
  return {
    resourceType: "Condition",
    id: input.id,
    ...(input.clinicalStatus === undefined
      ? {}
      : { clinicalStatus: concept(`${HL7_TERMINOLOGY_PREFIX}condition-clinical`, input.clinicalStatus) }),
    ...(input.verificationStatus === undefined
      ? {}
      : { verificationStatus: input.verificationStatus }),
    ...(input.categoryText === undefined ? {} : { category: [{ text: input.categoryText }] }),
    code: codeable(input.codeText, input.code),
    subject: { reference: input.subjectReference },
    ...(input.encounterReference === undefined
      ? {}
      : { encounter: { reference: input.encounterReference } }),
    ...(input.onsetDateTime === undefined ? {} : { onsetDateTime: input.onsetDateTime }),
    ...(input.recordedDate === undefined ? {} : { recordedDate: input.recordedDate }),
    ...(input.note === undefined ? {} : { note: [{ text: input.note }] }),
  };
}

export function toFhirAllergyIntolerance(input: AllergyIntoleranceInput): FhirResource {
  return {
    resourceType: "AllergyIntolerance",
    id: input.id,
    ...(input.clinicalStatus === undefined
      ? {}
      : {
          clinicalStatus: concept(
            `${HL7_TERMINOLOGY_PREFIX}allergyintolerance-clinical`,
            input.clinicalStatus,
          ),
        }),
    ...(input.verificationStatus === undefined
      ? {}
      : {
          verificationStatus: concept(
            `${HL7_TERMINOLOGY_PREFIX}allergyintolerance-verification`,
            input.verificationStatus,
          ),
        }),
    ...(input.type === undefined ? {} : { type: input.type }),
    ...(input.category === undefined ? {} : { category: [...input.category] }),
    ...(input.criticality === undefined ? {} : { criticality: input.criticality }),
    code: codeable(input.codeText, input.code),
    patient: { reference: input.patientReference },
    ...(input.onsetDateTime === undefined ? {} : { onsetDateTime: input.onsetDateTime }),
    ...(input.recordedDate === undefined ? {} : { recordedDate: input.recordedDate }),
    ...(input.note === undefined ? {} : { note: [{ text: input.note }] }),
    ...(input.reaction === undefined
      ? {}
      : {
          reaction: input.reaction.map((reaction) => ({
            manifestation: [{ text: reaction.manifestationText }],
            ...(reaction.severity === undefined ? {} : { severity: reaction.severity }),
            ...(reaction.description === undefined ? {} : { description: reaction.description }),
          })),
        }),
  };
}

export function toFhirImmunization(input: ImmunizationInput): FhirResource {
  return {
    resourceType: "Immunization",
    id: input.id,
    status: input.status,
    vaccineCode: codeable(input.vaccineCodeText, input.vaccineCode),
    patient: { reference: input.patientReference },
    ...(input.encounterReference === undefined
      ? {}
      : { encounter: { reference: input.encounterReference } }),
    occurrenceDateTime: input.occurrenceDateTime,
    recorded: input.occurrenceDateTime,
    ...(input.lotNumber === undefined ? {} : { lotNumber: input.lotNumber }),
    ...(input.expirationDate === undefined ? {} : { expirationDate: input.expirationDate }),
    ...(input.siteText === undefined ? {} : { site: { text: input.siteText } }),
    ...(input.routeText === undefined ? {} : { route: { text: input.routeText } }),
    ...(input.doseQuantity === undefined
      ? {}
      : {
          doseQuantity: {
            value: input.doseQuantity.value,
            unit: input.doseQuantity.unit,
            system: UCUM_SYSTEM,
            code: input.doseQuantity.code,
          },
        }),
    ...(input.performerDisplay === undefined
      ? {}
      : { performer: [{ actor: { display: input.performerDisplay } }] }),
    ...(input.note === undefined ? {} : { note: [{ text: input.note }] }),
    ...(input.protocolApplied === undefined
      ? {}
      : {
          protocolApplied: input.protocolApplied.map((protocol) => ({
            ...(protocol.series === undefined ? {} : { series: protocol.series }),
            ...(protocol.doseNumberPositiveInt === undefined
              ? {}
              : { doseNumberPositiveInt: protocol.doseNumberPositiveInt }),
            ...(protocol.targetDiseaseText === undefined
              ? {}
              : { targetDisease: [{ text: protocol.targetDiseaseText }] }),
          })),
        }),
  };
}

export function toFhirDiagnosticReport(input: DiagnosticReportInput): FhirResource {
  return {
    resourceType: "DiagnosticReport",
    id: input.id,
    status: input.status,
    ...(input.categoryText === undefined ? {} : { category: [{ text: input.categoryText }] }),
    code: codeable(input.codeText, input.code),
    subject: { reference: input.subjectReference },
    ...(input.encounterReference === undefined
      ? {}
      : { encounter: { reference: input.encounterReference } }),
    ...(input.effectiveDateTime === undefined ? {} : { effectiveDateTime: input.effectiveDateTime }),
    ...(input.issued === undefined ? {} : { issued: input.issued }),
    ...(input.performerDisplay === undefined ? {} : { performer: [{ display: input.performerDisplay }] }),
    ...(input.resultReferences === undefined
      ? {}
      : { result: input.resultReferences.map((reference) => ({ reference })) }),
    ...(input.conclusion === undefined ? {} : { conclusion: input.conclusion }),
    ...(input.conclusionCodeText === undefined
      ? {}
      : { conclusionCode: [{ text: input.conclusionCodeText }] }),
  };
}

/* --------------------------- mappers (resource -> input) --------------------------- */

type Obj = Record<string, unknown>;

function asObj(value: unknown, label: string): Obj {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`invalid_fhir_resource:${label}`);
  }
  return value as Obj;
}

function expectType(resource: unknown, resourceType: string): Obj {
  const obj = asObj(resource, "resource");
  if (obj.resourceType !== resourceType) throw new Error(`invalid_fhir_resource:${resourceType}`);
  return obj;
}

function str(obj: Obj, key: string, label = key): string {
  const value = obj[key];
  if (typeof value !== "string" || value.length === 0) throw new Error(`invalid_fhir_resource:${label}`);
  return value;
}

function optStr(obj: Obj, key: string): string | undefined {
  const value = obj[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function ref(obj: Obj, key: string, label = key): string {
  const value = obj[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`invalid_fhir_resource:${label}`);
  }
  return str(value as Obj, "reference", `${label}.reference`);
}

function optRef(obj: Obj, key: string): string | undefined {
  const value = obj[key];
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return optStr(value as Obj, "reference");
}

function textOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  return optStr(value as Obj, "text");
}

function firstCoding(value: unknown): FhirCoding | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const obj = value as Obj;
  const list = obj.coding;
  if (Array.isArray(list) && list.length > 0) {
    const first = list[0];
    if (typeof first === "object" && first !== null && !Array.isArray(first)) {
      const codingObj = first as Obj;
      const system = optStr(codingObj, "system");
      const code = optStr(codingObj, "code");
      if (system !== undefined && code !== undefined) {
        const display = optStr(codingObj, "display");
        return { system, code, ...(display === undefined ? {} : { display }) };
      }
    }
  }
  return undefined;
}

function codeableParts(value: unknown, label: string): { text: string; code?: FhirCoding } {
  const obj = asObj(value, label);
  const text = optStr(obj, "text") ?? firstCoding(obj)?.display ?? firstCoding(obj)?.code;
  if (text === undefined) throw new Error(`invalid_fhir_resource:${label}`);
  const code = firstCoding(obj);
  return { text, ...(code === undefined ? {} : { code }) };
}

function statusCodeOf(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    return firstCoding(value)?.code ?? optStr(value as Obj, "text");
  }
  return undefined;
}

function noteText(obj: Obj): string | undefined {
  const notes = obj.note;
  if (!Array.isArray(notes) || notes.length === 0) return undefined;
  return textOf(notes[0]);
}

export function fromFhirEncounter(resource: unknown): EncounterInput {
  const obj = expectType(resource, "Encounter");
  const klass = asObj(obj.class, "class");
  const period = typeof obj.period === "object" && obj.period !== null ? (obj.period as Obj) : undefined;
  const participant = Array.isArray(obj.participant) && obj.participant.length > 0
    ? asObj(obj.participant[0], "participant")
    : undefined;
  const individual = participant === undefined ? undefined : optRef(participant, "individual");
  const participantDisplay =
    individual !== undefined
      ? undefined
      : participant !== undefined && typeof participant.individual === "object" && participant.individual !== null
        ? optStr(participant.individual as Obj, "display")
        : undefined;
  const serviceProvider =
    typeof obj.serviceProvider === "object" && obj.serviceProvider !== null
      ? optStr(obj.serviceProvider as Obj, "display")
      : undefined;
  const type = Array.isArray(obj.type) && obj.type.length > 0 ? textOf(obj.type[0]) : undefined;
  const reason = Array.isArray(obj.reasonCode) && obj.reasonCode.length > 0 ? textOf(obj.reasonCode[0]) : undefined;
  const status = str(obj, "status");
  const classCode = str(klass, "code");
  const classDisplay = optStr(klass, "display");
  const periodStart = period === undefined ? undefined : optStr(period, "start");
  const periodEnd = period === undefined ? undefined : optStr(period, "end");
  return {
    id: str(obj, "id"),
    status: status as EncounterInput["status"],
    classCode,
    ...(classDisplay === undefined ? {} : { classDisplay }),
    ...(type === undefined ? {} : { typeText: type }),
    subjectReference: ref(obj, "subject"),
    ...(periodStart === undefined ? {} : { periodStart }),
    ...(periodEnd === undefined ? {} : { periodEnd }),
    ...(reason === undefined ? {} : { reasonText: reason }),
    ...(participantDisplay === undefined ? {} : { participantDisplay }),
    ...(serviceProvider === undefined ? {} : { serviceProviderDisplay: serviceProvider }),
  };
}

export function fromFhirCondition(resource: unknown): ConditionInput {
  const obj = expectType(resource, "Condition");
  const { text, code } = codeableParts(obj.code, "code");
  const clinical = statusCodeOf(obj.clinicalStatus);
  const verification = statusCodeOf(obj.verificationStatus);
  const category = Array.isArray(obj.category) && obj.category.length > 0 ? textOf(obj.category[0]) : undefined;
  const encounter = optRef(obj, "encounter");
  const note = noteText(obj);
  const onsetDateTime = optStr(obj, "onsetDateTime");
  const recordedDate = optStr(obj, "recordedDate");
  return {
    id: str(obj, "id"),
    subjectReference: ref(obj, "subject"),
    codeText: text,
    ...(code === undefined ? {} : { code }),
    ...(clinical === undefined ? {} : { clinicalStatus: clinical as ConditionInput["clinicalStatus"] }),
    ...(verification === undefined
      ? {}
      : { verificationStatus: verification as ConditionInput["verificationStatus"] }),
    ...(category === undefined ? {} : { categoryText: category }),
    ...(onsetDateTime === undefined ? {} : { onsetDateTime }),
    ...(recordedDate === undefined ? {} : { recordedDate }),
    ...(encounter === undefined ? {} : { encounterReference: encounter }),
    ...(note === undefined ? {} : { note }),
  };
}

export function fromFhirAllergyIntolerance(resource: unknown): AllergyIntoleranceInput {
  const obj = expectType(resource, "AllergyIntolerance");
  const { text, code } = codeableParts(obj.code, "code");
  const clinical = statusCodeOf(obj.clinicalStatus);
  const verification = statusCodeOf(obj.verificationStatus);
  const category = Array.isArray(obj.category)
    ? obj.category.filter((value): value is string => typeof value === "string")
    : undefined;
  const note = noteText(obj);
  const onsetDateTime = optStr(obj, "onsetDateTime");
  const recordedDate = optStr(obj, "recordedDate");
  const reaction = Array.isArray(obj.reaction)
    ? obj.reaction.map((item) => {
        const reactionObj = asObj(item, "reaction");
        const manifestation = Array.isArray(reactionObj.manifestation)
          ? reactionObj.manifestation.map(textOf).find((value) => value !== undefined)
          : undefined;
        if (manifestation === undefined) throw new Error("invalid_fhir_resource:reaction");
        const severity = optStr(reactionObj, "severity");
        const description = optStr(reactionObj, "description");
        return {
          manifestationText: manifestation,
          ...(severity === undefined ? {} : { severity: severity as AllergyReactionInput["severity"] }),
          ...(description === undefined ? {} : { description }),
        };
      })
    : undefined;
  return {
    id: str(obj, "id"),
    patientReference: ref(obj, "patient"),
    codeText: text,
    ...(code === undefined ? {} : { code }),
    ...(clinical === undefined
      ? {}
      : { clinicalStatus: clinical as AllergyIntoleranceInput["clinicalStatus"] }),
    ...(verification === undefined
      ? {}
      : { verificationStatus: verification as AllergyIntoleranceInput["verificationStatus"] }),
    ...(optStr(obj, "type") === undefined
      ? {}
      : { type: optStr(obj, "type") as AllergyIntoleranceInput["type"] }),
    ...(category === undefined ? {} : { category: category as AllergyIntoleranceInput["category"] }),
    ...(optStr(obj, "criticality") === undefined
      ? {}
      : { criticality: optStr(obj, "criticality") as AllergyIntoleranceInput["criticality"] }),
    ...(onsetDateTime === undefined ? {} : { onsetDateTime }),
    ...(recordedDate === undefined ? {} : { recordedDate }),
    ...(note === undefined ? {} : { note }),
    ...(reaction === undefined ? {} : { reaction }),
  };
}

export function fromFhirImmunization(resource: unknown): ImmunizationInput {
  const obj = expectType(resource, "Immunization");
  const { text, code } = codeableParts(obj.vaccineCode, "vaccineCode");
  const occurrence = optStr(obj, "occurrenceDateTime");
  if (occurrence === undefined) throw new Error("invalid_fhir_resource:occurrenceDateTime");
  const dose = typeof obj.doseQuantity === "object" && obj.doseQuantity !== null ? (obj.doseQuantity as Obj) : undefined;
  const doseValue = dose?.value;
  const doseUnit = dose === undefined ? undefined : optStr(dose, "unit");
  const doseCode = dose === undefined ? undefined : optStr(dose, "code");
  const performer =
    Array.isArray(obj.performer) && obj.performer.length > 0
      ? (() => {
          const first = asObj(obj.performer[0], "performer");
          const actor = typeof first.actor === "object" && first.actor !== null ? (first.actor as Obj) : undefined;
          return actor === undefined ? undefined : optStr(actor, "display");
        })()
      : undefined;
  const site = textOf(obj.site);
  const route = textOf(obj.route);
  const protocolApplied = Array.isArray(obj.protocolApplied)
    ? obj.protocolApplied.map((item) => {
        const protocol = asObj(item, "protocolApplied");
        const target = Array.isArray(protocol.targetDisease) ? protocol.targetDisease.map(textOf).find((v) => v !== undefined) : undefined;
        return {
          ...(optStr(protocol, "series") === undefined ? {} : { series: optStr(protocol, "series") }),
          ...(typeof protocol.doseNumberPositiveInt === "number"
            ? { doseNumberPositiveInt: protocol.doseNumberPositiveInt }
            : {}),
          ...(target === undefined ? {} : { targetDiseaseText: target }),
        };
      })
    : undefined;
  const note = noteText(obj);
  const encounter = optRef(obj, "encounter");
  const lotNumber = optStr(obj, "lotNumber");
  const expirationDate = optStr(obj, "expirationDate");
  return {
    id: str(obj, "id"),
    patientReference: ref(obj, "patient"),
    status: str(obj, "status") as ImmunizationInput["status"],
    vaccineCodeText: text,
    ...(code === undefined ? {} : { vaccineCode: code }),
    occurrenceDateTime: occurrence,
    ...(encounter === undefined ? {} : { encounterReference: encounter }),
    ...(lotNumber === undefined ? {} : { lotNumber }),
    ...(expirationDate === undefined ? {} : { expirationDate }),
    ...(site === undefined ? {} : { siteText: site }),
    ...(route === undefined ? {} : { routeText: route }),
    ...(typeof doseValue === "number" && doseUnit !== undefined && doseCode !== undefined
      ? { doseQuantity: { value: doseValue, unit: doseUnit, code: doseCode } }
      : {}),
    ...(performer === undefined ? {} : { performerDisplay: performer }),
    ...(note === undefined ? {} : { note }),
    ...(protocolApplied === undefined ? {} : { protocolApplied }),
  };
}

export function fromFhirDiagnosticReport(resource: unknown): DiagnosticReportInput {
  const obj = expectType(resource, "DiagnosticReport");
  const { text, code } = codeableParts(obj.code, "code");
  const category = Array.isArray(obj.category) && obj.category.length > 0 ? textOf(obj.category[0]) : undefined;
  const performer =
    Array.isArray(obj.performer) && obj.performer.length > 0
      ? (() => {
          const first = asObj(obj.performer[0], "performer");
          return optStr(first, "display");
        })()
      : undefined;
  const resultReferences = Array.isArray(obj.result)
    ? obj.result.map((item, index) =>
        str(asObj(item, `result[${index}]`), "reference", `result[${index}].reference`),
      )
    : undefined;
  const conclusionCode =
    Array.isArray(obj.conclusionCode) && obj.conclusionCode.length > 0
      ? textOf(obj.conclusionCode[0])
      : undefined;
  const encounter = optRef(obj, "encounter");
  const effectiveDateTime = optStr(obj, "effectiveDateTime");
  const issued = optStr(obj, "issued");
  const conclusion = optStr(obj, "conclusion");
  return {
    id: str(obj, "id"),
    subjectReference: ref(obj, "subject"),
    status: str(obj, "status") as DiagnosticReportInput["status"],
    codeText: text,
    ...(code === undefined ? {} : { code }),
    ...(category === undefined ? {} : { categoryText: category }),
    ...(effectiveDateTime === undefined ? {} : { effectiveDateTime }),
    ...(issued === undefined ? {} : { issued }),
    ...(encounter === undefined ? {} : { encounterReference: encounter }),
    ...(performer === undefined ? {} : { performerDisplay: performer }),
    ...(resultReferences === undefined ? {} : { resultReferences }),
    ...(conclusion === undefined ? {} : { conclusion }),
    ...(conclusionCode === undefined ? {} : { conclusionCodeText: conclusionCode }),
  };
}

/** Synthetic-safe default code system for local builders when no external terminology is licensed. */
export const SANCHO_CONDITION_SYSTEM = `${SANCHO_SYSTEM_PREFIX}condition-code`;
export const SANCHO_ALLERGY_SYSTEM = `${SANCHO_SYSTEM_PREFIX}allergy-code`;
export const SANCHO_IMMUNIZATION_SYSTEM = `${SANCHO_SYSTEM_PREFIX}vaccine-code`;
export const SANCHO_DIAGNOSTIC_SYSTEM = `${SANCHO_SYSTEM_PREFIX}diagnostic-code`;
