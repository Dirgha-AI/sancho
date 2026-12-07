import { type CaseRecord } from "@sancho/core";
import { apiUrl } from "../net/api-url";
import type { LocalStore } from "../store/local";
export const BACKOFF_BASE_MS = 2000;
export const BACKOFF_CAP_MS = 300000;
export function backoffDelayMs(attempt: number): number { return Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1), BACKOFF_CAP_MS); }
export type UploadOutcome = "sent" | "retry" | "rejected";
export function classifyResponse(status: number | "network" | "timeout"): UploadOutcome { if (status === "network" || status === "timeout" || status === 408 || status === 429 || (typeof status === "number" && status >= 500)) return "retry"; if (typeof status === "number" && status >= 200 && status < 300) return "sent"; return "rejected"; }

/** A durable, ordered case uploader. The server's idempotency key is the case ID. */
export function createQueue(deps: { store: LocalStore; post: (path: string, body: unknown, signal: AbortSignal, headers?: Record<string, string>) => Promise<Response>; online: () => boolean; now: () => number; onState?: (id: string, state: "sent" | "rejected") => void }) {
  let stopped = false;
  let running = false;
  const runOnce = async () => {
    if (stopped || running || !deps.online()) return;
    running = true;
    try {
      const uploads = (await deps.store.listUploads()).filter((row) => row.kind === "case" && row.state !== "sent").sort((a, b) => a.nextAttemptAt - b.nextAttemptAt || a.id.localeCompare(b.id));
      for (const upload of uploads) {
        if (upload.nextAttemptAt > deps.now()) break;
        const record = await deps.store.getCase(upload.id);
        if (!record) { await deps.store.deleteUpload(upload.id); continue; }
        // The API owns the audit trail: a case-create payload must not carry audit
        // events, or the server rejects it (400) as a client trying to forge an
        // approval. The on-device copy keeps them; only the upload is stripped.
        const payload: CaseRecord = { ...record, auditEvents: [] };
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        let outcome: UploadOutcome;
        try { outcome = classifyResponse((await deps.post(apiUrl("/v1/cases", {}), payload, controller.signal, { "Idempotency-Key": upload.id })).status); }
        catch (error) { outcome = error instanceof DOMException && error.name === "AbortError" ? "retry" : "retry"; }
        finally { clearTimeout(timer); }
        if (outcome === "sent") {
          await deps.store.setQueueState(upload.id, "sent");
          await deps.store.updateUpload(upload.id, { state: "sent", lastError: undefined });
          deps.onState?.(upload.id, "sent");
          continue;
        }
        const attempts = upload.attempts + 1;
        if (outcome === "rejected") {
          await deps.store.setQueueState(upload.id, "rejected");
          await deps.store.updateUpload(upload.id, { state: "failed", attempts, nextAttemptAt: Number.MAX_SAFE_INTEGER, lastError: "rejected" });
          deps.onState?.(upload.id, "rejected");
          continue;
        }
        await deps.store.updateUpload(upload.id, { state: "retrying", attempts, nextAttemptAt: deps.now() + backoffDelayMs(attempts), lastError: "network" });
        break;
      }
    } finally { running = false; }
  };
  const start = () => { const timer = setInterval(() => void runOnce(), 1000); const online = () => void runOnce(); window.addEventListener("online", online); return () => { stopped = true; clearInterval(timer); window.removeEventListener("online", online); }; };
  return { enqueue: async (record: CaseRecord) => { await deps.store.saveCase(record, "queued"); void runOnce(); }, runOnce, start };
}
