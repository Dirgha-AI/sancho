/**
 * What the gateway records for one provider call. Holds no input or output content.
 */
export interface Provenance {
  readonly provider: string;
  readonly model: string;
  readonly language: string;
  readonly consentId: string;
  readonly timestamp: string;
  readonly retentionNote: string;
}
