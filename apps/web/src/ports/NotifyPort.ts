/**
 * NotifyPort — the outbound-message seam.
 *
 * A notification is a channel, a recipient, a template and template data; the
 * port never sees a provider's message format. The mock adapter keeps
 * deliveries in memory so tests can assert on them.
 */

export type NotificationChannel = "email" | "sms" | "push";

export interface Notification {
  readonly channel: NotificationChannel;
  readonly recipient: string;
  readonly template: string;
  readonly data?: Readonly<Record<string, string>>;
}

export interface DeliveryReceipt {
  readonly id: string;
  readonly acceptedAtISO: string;
}

export interface NotifyRefusal {
  readonly ok: false;
  readonly code: "NOTIFY_UNAVAILABLE" | "NOTIFY_INVALID";
  readonly message: string;
}

export type NotifyResult<T = DeliveryReceipt> = { readonly ok: true; readonly value: T } | NotifyRefusal;

export interface NotifyPort {
  /** Hand one notification to the channel. Validation failures are refusals. */
  readonly send: (notification: Notification) => Promise<NotifyResult>;
}

export interface MockNotifyAdapterOptions {
  /** Clock for receipt timestamps. Defaults to the Unix epoch so runs are reproducible. */
  readonly now?: () => Date;
}

/** Deterministic in-memory adapter: sequential ids, injectable clock, no network. */
export class MockNotifyAdapter implements NotifyPort {
  readonly #now: () => Date;
  readonly #sent: Notification[] = [];
  #nextId = 0;

  constructor(options: MockNotifyAdapterOptions = {}) {
    this.#now = options.now ?? (() => new Date(0));
  }

  /** Everything sent so far, in order. */
  get sent(): readonly Notification[] {
    return this.#sent;
  }

  async send(notification: Notification): Promise<NotifyResult> {
    if (notification.recipient.trim() === "") {
      return { ok: false, code: "NOTIFY_INVALID", message: "recipient is required" };
    }
    this.#sent.push(notification);
    this.#nextId += 1;
    return { ok: true, value: { id: `mock-notify-${this.#nextId}`, acceptedAtISO: this.#now().toISOString() } };
  }
}

/** Fail-closed default: no channel is configured, so every send refuses. */
export const unavailableNotifyAdapter: NotifyPort = {
  send: async () => ({ ok: false, code: "NOTIFY_UNAVAILABLE", message: "notify adapter is not configured" }),
};
