import { randomUUID } from "node:crypto";
import { TenantRole } from "@sancho/core";
import type { Hono } from "hono";
import type { Context } from "hono";
import { ApiError } from "../errors.js";
import { LIMITS, readBoundedJson } from "../middleware/body-limit.js";
import { readTenantContext, requireTenantAdmin, type TenantAuthOptions } from "../middleware/tenant.js";
import {
  SCIM_LIST_SCHEMA,
  SCIM_USER_SCHEMA,
  ScimListener,
  type ScimListResponse,
  type ScimPatchRequest,
  type ScimUserDirectory,
  type ScimUserResource,
} from "../scim/scim-listener.js";

interface StoredScimUser {
  readonly tenantId: string;
  readonly user: ScimUserResource;
}

/**
 * Volatile, tenant-scoped SCIM user directory for embedding applications and tests.
 * A production deployment that needs durable provisioning supplies its own
 * ScimUserDirectory through AppDeps instead of relying on process memory.
 */
export class InMemoryScimUserDirectory implements ScimUserDirectory {
  private readonly users = new Map<string, StoredScimUser>();

  private key(tenantId: string, id: string): string {
    return `${tenantId}:${id}`;
  }

  async getUser(tenantId: string, id: string): Promise<ScimUserResource | undefined> {
    const stored = this.users.get(this.key(tenantId, id));
    return stored !== undefined && stored.tenantId === tenantId ? stored.user : undefined;
  }

  async getUserByUsername(tenantId: string, userName: string): Promise<ScimUserResource | undefined> {
    for (const stored of this.users.values()) {
      if (stored.tenantId === tenantId && stored.user.userName === userName) {
        return stored.user;
      }
    }
    return undefined;
  }

  async createUser(
    tenantId: string,
    user: Omit<ScimUserResource, "id" | "meta" | "schemas">,
  ): Promise<ScimUserResource> {
    const id = randomUUID();
    const now = new Date().toISOString();
    const created: ScimUserResource = {
      schemas: [SCIM_USER_SCHEMA],
      id,
      ...user,
      meta: {
        resourceType: "User",
        created: now,
        lastModified: now,
        location: `/v1/scim/v2/Users/${id}`,
      },
    };
    this.users.set(this.key(tenantId, id), { tenantId, user: created });
    return created;
  }

  async updateUser(
    tenantId: string,
    id: string,
    user: Omit<ScimUserResource, "id" | "meta" | "schemas">,
  ): Promise<ScimUserResource> {
    const existing = await this.getUser(tenantId, id);
    if (existing === undefined) throw new ApiError("not_found");
    const updated: ScimUserResource = {
      ...existing,
      ...user,
      meta: { ...existing.meta, lastModified: new Date().toISOString() },
    };
    this.users.set(this.key(tenantId, id), { tenantId, user: updated });
    return updated;
  }

  async deleteUser(tenantId: string, id: string): Promise<void> {
    this.users.delete(this.key(tenantId, id));
  }

  async listUsers(
    tenantId: string,
    options: { startIndex?: number; count?: number; filter?: string },
  ): Promise<ScimListResponse<ScimUserResource>> {
    let all = [...this.users.values()]
      .filter((stored) => stored.tenantId === tenantId)
      .map((stored) => stored.user);

    if (options.filter !== undefined && options.filter.trim().length > 0) {
      const userName = parseUserNameEqFilter(options.filter);
      if (userName === undefined) throw new ApiError("invalid_request", ["filter"]);
      all = all.filter((user) => user.userName === userName);
    }

    const startIndex = options.startIndex !== undefined && options.startIndex > 0 ? options.startIndex : 1;
    const count = options.count !== undefined && options.count > 0 ? options.count : 100;
    const paged = all.slice(startIndex - 1, startIndex - 1 + count);
    return {
      schemas: [SCIM_LIST_SCHEMA],
      totalResults: all.length,
      startIndex,
      itemsPerPage: paged.length,
      Resources: paged,
    };
  }
}

function parseUserNameEqFilter(filter: string): string | undefined {
  const match = /^\s*userName\s+eq\s+(\S+)\s*$/.exec(filter);
  if (match === null) return undefined;
  const raw = match[1] ?? "";
  const value = raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
  return value.length > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validateUserBody(body: unknown): Record<string, unknown> {
  if (!isRecord(body)) {
    throw new ApiError("invalid_request", ["body"]);
  }
  if (body.roles !== undefined) {
    if (!Array.isArray(body.roles)) {
      throw new ApiError("invalid_request", ["roles"]);
    }
    for (const role of body.roles) {
      if (!isRecord(role) || typeof role.value !== "string" || !TenantRole.safeParse(role.value).success) {
        throw new ApiError("invalid_request", ["roles"]);
      }
    }
  }
  if (body.emails !== undefined) {
    if (!Array.isArray(body.emails)) {
      throw new ApiError("invalid_request", ["emails"]);
    }
    for (const email of body.emails) {
      if (!isRecord(email) || typeof email.value !== "string" || email.value.trim().length === 0) {
        throw new ApiError("invalid_request", ["emails"]);
      }
    }
  }
  if (body.active !== undefined && typeof body.active !== "boolean") {
    throw new ApiError("invalid_request", ["active"]);
  }
  return body;
}

function validatePatchBody(body: unknown): ScimPatchRequest {
  if (!isRecord(body) || !Array.isArray(body.Operations)) {
    throw new ApiError("invalid_request", ["Operations"]);
  }
  for (const operation of body.Operations) {
    if (
      !isRecord(operation) ||
      (operation.op !== "add" && operation.op !== "replace" && operation.op !== "remove") ||
      !("value" in operation)
    ) {
      throw new ApiError("invalid_request", ["Operations"]);
    }
  }
  return body as unknown as ScimPatchRequest;
}

function parsePaging(raw: string | undefined, field: string): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new ApiError("invalid_request", [field]);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) {
    throw new ApiError("invalid_request", [field]);
  }
  return value;
}

const SCIM_BASES = ["/v1/scim/v2", "/scim/v2"] as const;

/**
 * Registers SCIM 2.0 Users routes under both the API prefix and the bare SCIM prefix.
 * Every operation requires a verified tenant context holding `org_admin`, and the
 * directory is always keyed by that verified organization — never by a header, query
 * or body field. Without a configured directory the routes fail closed with
 * `provider_unconfigured` after the authorization check.
 */
export function registerScimRoutes(
  app: Hono,
  listener: ScimListener | null,
  demoMode: boolean,
  auth: TenantAuthOptions,
): void {
  function requireAdmin(c: Context): { readonly tenantId: string; readonly listener: ScimListener } {
    const context = readTenantContext(c, demoMode, auth);
    requireTenantAdmin(context, context.organizationId);
    if (listener === null) {
      throw new ApiError("provider_unconfigured");
    }
    return { tenantId: context.organizationId, listener };
  }

  for (const base of SCIM_BASES) {
    app.get(`${base}/Users`, async (c) => {
      const { tenantId, listener: active } = requireAdmin(c);
      const startIndex = parsePaging(c.req.query("startIndex"), "startIndex");
      const count = parsePaging(c.req.query("count"), "count");
      const filter = c.req.query("filter");
      return c.json(await active.listUsers(tenantId, { startIndex, count, filter }));
    });

    app.post(`${base}/Users`, async (c) => {
      const { tenantId, listener: active } = requireAdmin(c);
      const body = validateUserBody(await readBoundedJson(c.req.raw, LIMITS.jsonBytes));
      return c.json(await active.createUser(tenantId, body), 201);
    });

    app.get(`${base}/Users/:id`, async (c) => {
      const { tenantId, listener: active } = requireAdmin(c);
      return c.json(await active.getUser(tenantId, c.req.param("id")));
    });

    app.put(`${base}/Users/:id`, async (c) => {
      const { tenantId, listener: active } = requireAdmin(c);
      const body = validateUserBody(await readBoundedJson(c.req.raw, LIMITS.jsonBytes));
      return c.json(await active.updateUser(tenantId, c.req.param("id"), body));
    });

    app.patch(`${base}/Users/:id`, async (c) => {
      const { tenantId, listener: active } = requireAdmin(c);
      const patch = validatePatchBody(await readBoundedJson(c.req.raw, LIMITS.jsonBytes));
      return c.json(await active.patchUser(tenantId, c.req.param("id"), patch));
    });

    app.delete(`${base}/Users/:id`, async (c) => {
      const { tenantId, listener: active } = requireAdmin(c);
      await active.deleteUser(tenantId, c.req.param("id"));
      return c.body(null, 204);
    });
  }
}
