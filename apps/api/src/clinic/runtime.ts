import type { Context } from "hono";
import { TenantContext, type Prescription } from "@sancho/core";
import { ApiError } from "../errors.js";
import { signJwt, verifyBearerJwt } from "../middleware/auth.js";
import { ClinicAccounts } from "./identity.js";
import { freeBytes } from "./preflight.js";
import {
  createReceipt,
  prescriptionSha256,
  ReceiptStore,
  type ApprovalReceipt,
  type StagedReceipt,
} from "./receipts.js";

export interface ClinicRuntimeOptions {
  readonly directory: string;
  readonly organizationId: string;
  readonly airGapped: boolean;
  readonly minFreeBytes: number;
  readonly accounts: ClinicAccounts;
  readonly receipts: ReceiptStore;
  readonly auth: {
    readonly jwtSecret: string;
    readonly jwtIssuer: string;
    readonly now?: () => number;
  };
}

export interface ClinicHealth {
  readonly box: true;
  readonly airGapped: boolean;
  readonly network: "air-gapped" | "connected";
  readonly store: "sqlite";
  readonly databaseIntegrity: "ok";
  readonly freeBytes: number;
  readonly minFreeBytes: number;
  readonly receipts: number;
}

/**
 * The runtime the API sees: local clinician sessions, per-clinician signing,
 * and the health facts that tell an operator the box is air-gapped.
 */
export class ClinicRuntime {
  readonly directory: string;
  readonly organizationId: string;
  readonly airGapped: boolean;
  readonly minFreeBytes: number;
  readonly accounts: ClinicAccounts;
  readonly receipts: ReceiptStore;
  private readonly auth: ClinicRuntimeOptions["auth"];

  constructor(options: ClinicRuntimeOptions) {
    this.directory = options.directory;
    this.organizationId = options.organizationId;
    this.airGapped = options.airGapped;
    this.minFreeBytes = options.minFreeBytes;
    this.accounts = options.accounts;
    this.receipts = options.receipts;
    this.auth = options.auth;
  }

  /** A clinician JWT for this box's organization. Demo mode never satisfies this. */
  requireClinician(c: Context): TenantContext {
    const claims = verifyBearerJwt(c, {
      secret: this.auth.jwtSecret,
      issuer: this.auth.jwtIssuer,
      now: this.auth.now,
    });
    const parsed = TenantContext.safeParse({
      organizationId: claims.organizationId,
      subjectId: claims.sub,
      roles: claims.roles,
      demo: false,
    });
    if (!parsed.success) throw new ApiError("tenant_context_required", ["tenant"]);
    if (parsed.data.organizationId !== this.organizationId) throw new ApiError("tenant_access_denied", ["tenant"]);
    if (!parsed.data.roles.includes("clinician")) throw new ApiError("tenant_access_denied", ["tenant"]);
    return parsed.data;
  }

  /**
   * Signs the approval before the store changes, but only commits the receipt
   * file after the store accepts it. A missing key throws here, so there is no
   * unsigned path through this method.
   */
  pendingReceipt(caseId: string, prescription: Prescription, clinicianId: string): StagedReceipt {
    const key = this.accounts.signerFor(clinicianId);
    const receipt = createReceipt(
      {
        type: "approval_receipt",
        caseId,
        prescriptionId: prescription.id,
        clinicianId,
        approvedAtISO: prescription.approvedAtISO,
        prescriptionSha256: prescriptionSha256(prescription),
      },
      clinicianId,
      key,
    );
    return this.receipts.stage(receipt);
  }

  receiptsFor(caseId: string): readonly ApprovalReceipt[] {
    return this.receipts.list(caseId);
  }

  /** Issues a local clinician session. The caller has already checked the password. */
  createSession(clinicianId: string, lifetimeSeconds = 12 * 60 * 60): {
    readonly token: string;
    readonly expiresAtISO: string;
  } {
    const nowSeconds = Math.floor((this.auth.now ?? Date.now)() / 1000);
    const expiresAt = nowSeconds + lifetimeSeconds;
    const token = signJwt({
      secret: this.auth.jwtSecret,
      issuer: this.auth.jwtIssuer,
      subjectId: clinicianId,
      organizationId: this.organizationId,
      roles: ["clinician"],
      expiresAtSeconds: expiresAt,
    });
    return { token, expiresAtISO: new Date(expiresAt * 1000).toISOString() };
  }

  health(): ClinicHealth {
    return {
      box: true,
      airGapped: this.airGapped,
      network: this.airGapped ? "air-gapped" : "connected",
      store: "sqlite",
      databaseIntegrity: "ok",
      freeBytes: freeBytes(this.directory),
      minFreeBytes: this.minFreeBytes,
      receipts: this.receipts.count(),
    };
  }
}
