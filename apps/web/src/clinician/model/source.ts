import { apiPath, type CaseRecord } from "@sancho/core";

export interface LocalCaseStore {
  list(filter?: { readonly status?: "needs_review" }): Promise<readonly CaseRecord[]>;
  get(id: string): Promise<CaseRecord | undefined>;
  upsert(record: CaseRecord): Promise<unknown>;
}
export interface CaseSource {
  listNeedsReview(): Promise<readonly CaseRecord[]>;
  get(id: string): Promise<CaseRecord | undefined>;
  save(record: CaseRecord): Promise<void>;
}

export function createGatewaySource(fetchFn: typeof fetch, origin = ""): CaseSource {
  const request = async (url: string, init?: RequestInit): Promise<Response> => fetchFn(`${origin}${url}`, init);
  return {
    async listNeedsReview() {
      const all: CaseRecord[] = [];
      let cursor: string | undefined;
      do {
        const response = await request(apiPath("/v1/cases", { status: "needs_review", cursor }));
        if (!response.ok) throw new Error("case list unavailable");
        const page = (await response.json()) as { items: CaseRecord[]; nextCursor?: string };
        all.push(...page.items);
        cursor = page.nextCursor;
      } while (cursor !== undefined);
      return all;
    },
    async get(id) {
      const response = await request(apiPath("/v1/cases/:id", { id }));
      return response.status === 404 ? undefined : response.ok ? ((await response.json()) as CaseRecord) : Promise.reject(new Error("case unavailable"));
    },
    async save(record) {
      const response = await request(apiPath("/v1/cases", {}), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(record) });
      if (!response.ok) throw new Error("case could not be saved");
    },
  };
}

export function createLocalSource(store: LocalCaseStore): CaseSource {
  return {
    listNeedsReview: () => store.list({ status: "needs_review" }),
    get: (id) => store.get(id),
    save: async (record) => { await store.upsert(record); },
  };
}
