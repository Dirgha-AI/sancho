import { describe, expect, it } from "vitest";
import { ScimListener, type ScimUserDirectory, type ScimUserResource } from "../src/scim/scim-listener.js";
import { ApiError } from "../src/errors.js";

class InMemoryScimDirectory implements ScimUserDirectory {
  private readonly users = new Map<string, ScimUserResource>();

  async getUser(tenantId: string, id: string): Promise<ScimUserResource | undefined> {
    return this.users.get(`${tenantId}:${id}`);
  }

  async getUserByUsername(tenantId: string, userName: string): Promise<ScimUserResource | undefined> {
    for (const u of this.users.values()) {
      if (u.userName === userName && u.meta.location?.includes(tenantId)) return u;
    }
    return undefined;
  }

  async createUser(tenantId: string, user: Omit<ScimUserResource, "id" | "meta" | "schemas">): Promise<ScimUserResource> {
    const id = `user-${this.users.size + 1}`;
    const now = new Date().toISOString();
    const created: ScimUserResource = {
      schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
      id,
      ...user,
      meta: {
        resourceType: "User",
        created: now,
        lastModified: now,
        location: `/scim/v2/${tenantId}/Users/${id}`,
      },
    };
    this.users.set(`${tenantId}:${id}`, created);
    return created;
  }

  async updateUser(tenantId: string, id: string, user: Omit<ScimUserResource, "id" | "meta" | "schemas">): Promise<ScimUserResource> {
    const existing = await this.getUser(tenantId, id);
    if (!existing) throw new ApiError("not_found");
    const now = new Date().toISOString();
    const updated: ScimUserResource = {
      ...existing,
      ...user,
      meta: { ...existing.meta, lastModified: now },
    };
    this.users.set(`${tenantId}:${id}`, updated);
    return updated;
  }

  async deleteUser(tenantId: string, id: string): Promise<void> {
    this.users.delete(`${tenantId}:${id}`);
  }

  async listUsers(tenantId: string, options: { startIndex?: number; count?: number; filter?: string }) {
    const all = Array.from(this.users.values()).filter((u) => u.meta.location?.includes(tenantId));
    const startIndex = options.startIndex || 1;
    const count = options.count || 100;
    const paged = all.slice(startIndex - 1, startIndex - 1 + count);
    return {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"] as const,
      totalResults: all.length,
      startIndex,
      itemsPerPage: paged.length,
      Resources: paged,
    };
  }
}

describe("ScimListener", () => {
  it("provisions users and triggers deactivation callback on deactivation", async () => {
    let deactivatedUser: string | undefined;
    const directory = new InMemoryScimDirectory();
    const listener = new ScimListener({
      directory,
      onUserDeactivated: async (_tenant, userId) => {
        deactivatedUser = userId;
      },
    });

    const user = await listener.createUser("org-alpha", {
      userName: "dr.sharma@hospital.org",
      emails: [{ value: "dr.sharma@hospital.org", primary: true }],
      roles: [{ value: "clinician", primary: true }],
      active: true,
    });

    expect(user.id).toBeDefined();
    expect(user.userName).toBe("dr.sharma@hospital.org");

    // Deactivate user via patch
    await listener.patchUser("org-alpha", user.id, {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"],
      Operations: [{ op: "replace", path: "active", value: false }],
    });

    expect(deactivatedUser).toBe(user.id);

    const reloaded = await listener.getUser("org-alpha", user.id);
    expect(reloaded.active).toBe(false);
  });
});
