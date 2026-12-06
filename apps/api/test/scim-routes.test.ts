import { randomBytes } from "node:crypto";
import type { TenantRole } from "@sancho/core";
import { describe, expect, it } from "vitest";
import {
  createApp,
  getCmekHelper,
  resolveCaseStore,
  resolveCmekHelper,
  resolveScimListener,
} from "../src/app.js";
import { ConfigError } from "../src/config.js";
import { CmekManager, type KmsKeyProvider } from "../src/crypto/cmek-manager.js";
import { ApiError } from "../src/errors.js";
import { signJwtForTests } from "../src/middleware/auth.js";
import { InMemoryScimUserDirectory } from "../src/routes/scim.js";
import { ScimListener } from "../src/scim/scim-listener.js";
import { MemoryCaseStore } from "../src/store/case-store.js";
import { PostgresRlsCaseStore, type PostgresPool } from "../src/store/postgres-rls-store.js";

const SECRET = "synthetic-jwt-secret-0123456789abcdef";

function token(organizationId = "org-a", roles: readonly TenantRole[] = ["org_admin"]): string {
  return signJwtForTests({ secret: SECRET, organizationId, roles });
}

function headers(organizationId = "org-a", roles: readonly TenantRole[] = ["org_admin"]): HeadersInit {
  return {
    "content-type": "application/json",
    authorization: `Bearer ${token(organizationId, roles)}`,
  };
}

function makeUser(userName = "dr.sharma@hospital.org", role: TenantRole = "clinician") {
  return {
    userName,
    emails: [{ value: userName, primary: true, type: "work" }],
    roles: [{ value: role, primary: true }],
    active: true,
  };
}

function liveApp(withDirectory = true) {
  const deactivated: string[] = [];
  const app = createApp(
    { demoMode: false, jwtSecret: SECRET },
    {
      store: new MemoryCaseStore(),
      ...(withDirectory
        ? {
            scimDirectory: new InMemoryScimUserDirectory(),
            onUserDeactivated: async (_tenantId: string, userId: string) => {
              deactivated.push(userId);
            },
          }
        : {}),
    },
  );
  return { app, deactivated };
}

class MockKmsProvider implements KmsKeyProvider {
  private readonly keys = new Map<string, { secret: Buffer; active: boolean }>([
    ["key-primary", { secret: randomBytes(32), active: true }],
    ["key-secondary", { secret: randomBytes(32), active: true }],
  ]);

  private xor(data: Buffer, secret: Buffer): Buffer {
    const out = Buffer.alloc(data.length);
    for (let i = 0; i < data.length; i++) {
      out[i] = data[i]! ^ secret[i % secret.length]!;
    }
    return out;
  }

  async encryptDataKey(keyId: string, plaintextKey: Buffer): Promise<Buffer> {
    const key = this.keys.get(keyId);
    if (!key || !key.active) throw new ApiError("unauthenticated");
    return this.xor(plaintextKey, key.secret);
  }

  async decryptDataKey(keyId: string, encryptedKey: Buffer): Promise<Buffer> {
    const key = this.keys.get(keyId);
    if (!key || !key.active) throw new ApiError("tenant_access_denied");
    return this.xor(encryptedKey, key.secret);
  }

  async isKeyActive(keyId: string): Promise<boolean> {
    return Boolean(this.keys.get(keyId)?.active);
  }

  revoke(keyId: string): void {
    const key = this.keys.get(keyId);
    if (key) key.active = false;
  }
}

describe("SCIM Users routes", () => {
  it("provisions, lists, reads, replaces, patches, deactivates and deletes users as org_admin", async () => {
    const { app, deactivated } = liveApp();

    const created = await app.request("/v1/scim/v2/Users", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(makeUser()),
    });
    expect(created.status).toBe(201);
    const user = (await created.json()) as {
      id: string;
      userName: string;
      active: boolean;
      roles: readonly { value: string }[];
      meta: { resourceType: string };
    };
    expect(user.id).toBeTruthy();
    expect(user.userName).toBe("dr.sharma@hospital.org");
    expect(user.active).toBe(true);
    expect(user.roles[0]?.value).toBe("clinician");
    expect(user.meta.resourceType).toBe("User");

    const duplicate = await app.request("/v1/scim/v2/Users", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(makeUser()),
    });
    expect(duplicate.status).toBe(409);
    expect(await duplicate.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "conflict" }) }),
    );

    const list = await app.request("/v1/scim/v2/Users", { headers: headers() });
    expect(list.status).toBe(200);
    const listed = (await list.json()) as { totalResults: number; Resources: readonly unknown[] };
    expect(listed.totalResults).toBe(1);
    expect(listed.Resources).toHaveLength(1);

    const filtered = await app.request(
      `/v1/scim/v2/Users?filter=${encodeURIComponent('userName eq "dr.sharma@hospital.org"')}`,
      { headers: headers() },
    );
    expect(filtered.status).toBe(200);
    expect(((await filtered.json()) as { totalResults: number }).totalResults).toBe(1);

    const read = await app.request(`/v1/scim/v2/Users/${user.id}`, { headers: headers() });
    expect(read.status).toBe(200);

    const replaced = await app.request(`/v1/scim/v2/Users/${user.id}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify(makeUser("dr.sharma@hospital.org", "caregiver")),
    });
    expect(replaced.status).toBe(200);
    expect(((await replaced.json()) as { roles: readonly { value: string }[] }).roles[0]?.value).toBe("caregiver");

    const patched = await app.request(`/v1/scim/v2/Users/${user.id}`, {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({
        schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
        Operations: [{ op: "replace", path: "active", value: false }],
      }),
    });
    expect(patched.status).toBe(200);
    expect(((await patched.json()) as { active: boolean }).active).toBe(false);
    expect(deactivated).toEqual([user.id]);

    const removed = await app.request(`/v1/scim/v2/Users/${user.id}`, { method: "DELETE", headers: headers() });
    expect(removed.status).toBe(204);

    const afterDelete = await app.request(`/v1/scim/v2/Users/${user.id}`, { headers: headers() });
    expect(afterDelete.status).toBe(404);
    expect(await afterDelete.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "not_found" }) }),
    );
  });

  it("rejects malformed paging, patch bodies, role values and unknown users", async () => {
    const { app } = liveApp();

    const badPaging = await app.request("/v1/scim/v2/Users?startIndex=abc", { headers: headers() });
    expect(badPaging.status).toBe(400);

    const badRole = await app.request("/v1/scim/v2/Users", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ userName: "x@hospital.org", roles: [{ value: "superuser" }], active: true }),
    });
    expect(badRole.status).toBe(400);
    expect(await badRole.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "invalid_request" }) }),
    );

    const badPatch = await app.request("/v1/scim/v2/Users/some-user", {
      method: "PATCH",
      headers: headers(),
      body: JSON.stringify({ schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"] }),
    });
    expect(badPatch.status).toBe(400);

    const missing = await app.request("/v1/scim/v2/Users/missing-user", { method: "DELETE", headers: headers() });
    expect(missing.status).toBe(404);
  });

  it("enforces tenant-admin RBAC: only org_admin in the owning tenant may use SCIM", async () => {
    const { app } = liveApp();

    for (const roles of [["patient"], ["clinician"], ["caregiver"], ["support_readonly"]] as const) {
      const list = await app.request("/v1/scim/v2/Users", { headers: headers("org-a", [...roles]) });
      expect(list.status).toBe(403);
      expect(await list.json()).toEqual(
        expect.objectContaining({ error: expect.objectContaining({ code: "tenant_access_denied" }) }),
      );
      const create = await app.request("/v1/scim/v2/Users", {
        method: "POST",
        headers: headers("org-a", [...roles]),
        body: JSON.stringify(makeUser()),
      });
      expect(create.status).toBe(403);
    }

    const unauthenticated = await app.request("/v1/scim/v2/Users");
    expect(unauthenticated.status).toBe(401);

    const adminList = await app.request("/v1/scim/v2/Users", { headers: headers() });
    expect(((await adminList.json()) as { totalResults: number }).totalResults).toBe(0);
  });

  it("isolates tenants and ignores spoofed tenant headers", async () => {
    const { app } = liveApp();

    const created = await app.request("/v1/scim/v2/Users", {
      method: "POST",
      headers: headers("org-a"),
      body: JSON.stringify(makeUser("a@hospital.org")),
    });
    expect(created.status).toBe(201);
    const userA = (await created.json()) as { id: string };

    const listB = await app.request("/v1/scim/v2/Users", { headers: headers("org-b") });
    expect(((await listB.json()) as { totalResults: number }).totalResults).toBe(0);

    const readCrossTenant = await app.request(`/v1/scim/v2/Users/${userA.id}`, { headers: headers("org-b") });
    expect(readCrossTenant.status).toBe(404);

    const spoofedCreate = await app.request("/v1/scim/v2/Users", {
      method: "POST",
      headers: { ...headers("org-b"), "X-Organization-Id": "org-a" },
      body: JSON.stringify(makeUser("b@hospital.org")),
    });
    expect(spoofedCreate.status).toBe(201);

    const listA = await app.request("/v1/scim/v2/Users", { headers: headers("org-a") });
    const bodyA = (await listA.json()) as { totalResults: number; Resources: readonly { userName: string }[] };
    expect(bodyA.totalResults).toBe(1);
    expect(bodyA.Resources[0]?.userName).toBe("a@hospital.org");

    const listB2 = await app.request("/v1/scim/v2/Users", { headers: headers("org-b") });
    const bodyB = (await listB2.json()) as { totalResults: number; Resources: readonly { userName: string }[] };
    expect(bodyB.totalResults).toBe(1);
    expect(bodyB.Resources[0]?.userName).toBe("b@hospital.org");
  });

  it("serves the bare /scim/v2 prefix against the same tenant directory", async () => {
    const { app } = liveApp();

    const created = await app.request("/v1/scim/v2/Users", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(makeUser()),
    });
    const user = (await created.json()) as { id: string };

    const readBare = await app.request(`/scim/v2/Users/${user.id}`, { headers: headers() });
    expect(readBare.status).toBe(200);

    const listBare = await app.request("/scim/v2/Users", { headers: headers() });
    expect(((await listBare.json()) as { totalResults: number }).totalResults).toBe(1);
  });

  it("fails closed with provider_unconfigured when no SCIM directory is configured", async () => {
    const { app } = liveApp(false);

    const adminList = await app.request("/v1/scim/v2/Users", { headers: headers() });
    expect(adminList.status).toBe(503);
    expect(await adminList.json()).toEqual(
      expect.objectContaining({ error: expect.objectContaining({ code: "provider_unconfigured" }) }),
    );

    const adminCreate = await app.request("/v1/scim/v2/Users", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(makeUser()),
    });
    expect(adminCreate.status).toBe(503);

    const patientList = await app.request("/v1/scim/v2/Users", { headers: headers("org-a", ["patient"]) });
    expect(patientList.status).toBe(403);

    const unauthenticated = await app.request("/v1/scim/v2/Users");
    expect(unauthenticated.status).toBe(401);
  });

  it("allows the synthetic demo tenant to provision without a bearer token", async () => {
    const app = createApp(
      { demoMode: true },
      { scimDirectory: new InMemoryScimUserDirectory() },
    );

    const created = await app.request("/v1/scim/v2/Users", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(makeUser()),
    });
    expect(created.status).toBe(201);

    const list = await app.request("/v1/scim/v2/Users");
    expect(list.status).toBe(200);
    expect(((await list.json()) as { totalResults: number }).totalResults).toBe(1);
  });
});

describe("enterprise wiring resolvers", () => {
  it("wires the CMEK helper round-trip and rotation through the configured KMS key", async () => {
    const kms = new MockKmsProvider();
    const helper = resolveCmekHelper({ kms, cmekKeyId: "key-primary" });
    expect(helper?.keyId).toBe("key-primary");

    const envelope = await helper!.encrypt("synthetic clinical note");
    expect(envelope.keyId).toBe("key-primary");
    expect((await helper!.decrypt(envelope)).toString("utf8")).toBe("synthetic clinical note");

    const rotated = await helper!.rotate(envelope, "key-secondary");
    expect(rotated.keyId).toBe("key-secondary");
    expect((await helper!.decrypt(rotated)).toString("utf8")).toBe("synthetic clinical note");
  });

  it("fails closed through the wired CMEK helper when the KMS key is revoked", async () => {
    const kms = new MockKmsProvider();
    const app = createApp(
      { demoMode: false, jwtSecret: SECRET },
      { store: new MemoryCaseStore(), kms, cmekKeyId: "key-primary" },
    );
    const helper = getCmekHelper(app);
    expect(helper).toBeDefined();

    const envelope = await helper!.encrypt("synthetic clinical note");
    kms.revoke("key-primary");

    await expect(helper!.decrypt(envelope)).rejects.toThrow("tenant_access_denied");
    await expect(helper!.encrypt("another note")).rejects.toThrow("unauthenticated");
    await expect(helper!.rotate(envelope, "key-secondary")).rejects.toThrow("tenant_access_denied");

    const plainApp = createApp({ demoMode: false, jwtSecret: SECRET }, { store: new MemoryCaseStore() });
    expect(getCmekHelper(plainApp)).toBeUndefined();
  });

  it("rejects ambiguous or incomplete CMEK, SCIM and store wiring at startup", () => {
    const kms = new MockKmsProvider();
    expect(() => resolveCmekHelper({ cmek: new CmekManager(kms), kms, cmekKeyId: "key-primary" })).toThrow(
      ConfigError,
    );
    expect(() => resolveCmekHelper({ kms })).toThrow(/CMEK_KEY_ID/);
    expect(() => resolveCmekHelper({ kms, cmekKeyId: "  " })).toThrow(/CMEK_KEY_ID/);
    expect(() => resolveCmekHelper({ cmekKeyId: "key-primary" })).toThrow(/CMEK_KEY_ID/);
    expect(resolveCmekHelper({})).toBeUndefined();
    expect(() =>
      createApp({ demoMode: false, jwtSecret: SECRET }, { kms }),
    ).toThrow(ConfigError);

    const directory = new InMemoryScimUserDirectory();
    const listener = resolveScimListener({ scimDirectory: directory });
    expect(listener).toBeInstanceOf(ScimListener);
    expect(resolveScimListener({})).toBeNull();
    expect(() => resolveScimListener({ scimDirectory: directory, scimListener: listener! })).toThrow(ConfigError);
    expect(() =>
      resolveScimListener({ scimListener: listener!, onUserDeactivated: async () => undefined }),
    ).toThrow(ConfigError);
  });

  it("selects the Postgres RLS store only from an explicitly supplied pool", () => {
    const pool = {
      connect: async () => {
        throw new Error("pool not used in this test");
      },
      query: async () => {
        throw new Error("pool not used in this test");
      },
    } as unknown as PostgresPool;

    expect(resolveCaseStore({ postgresPool: pool })).toBeInstanceOf(PostgresRlsCaseStore);
    expect(resolveCaseStore({})).toBeInstanceOf(MemoryCaseStore);
    expect(() => resolveCaseStore({ store: new MemoryCaseStore(), postgresPool: pool })).toThrow(ConfigError);
  });
});
