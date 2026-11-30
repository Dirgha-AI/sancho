import { randomUUID } from "node:crypto";
import { type TenantRole } from "@sancho/core";
import { ApiError } from "../errors.js";

export const SCIM_USER_SCHEMA = "urn:ietf:params:scim:schemas:core:2.0:User" as const;
export const SCIM_LIST_SCHEMA = "urn:ietf:params:scim:api:messages:2.0:ListResponse" as const;

export interface ScimName {
  readonly formatted?: string;
  readonly familyName?: string;
  readonly givenName?: string;
}

export interface ScimEmail {
  readonly value: string;
  readonly primary?: boolean;
  readonly type?: string;
}

export interface ScimRole {
  readonly value: TenantRole;
  readonly primary?: boolean;
}

export interface ScimMeta {
  readonly resourceType: "User";
  readonly created: string;
  readonly lastModified: string;
  readonly location?: string;
}

export interface ScimUserResource {
  readonly schemas: readonly [typeof SCIM_USER_SCHEMA];
  readonly id: string;
  readonly externalId?: string;
  readonly userName: string;
  readonly name?: ScimName;
  readonly emails: readonly ScimEmail[];
  readonly roles: readonly ScimRole[];
  readonly active: boolean;
  readonly meta: ScimMeta;
}

export interface ScimPatchOperation {
  readonly op: "add" | "replace" | "remove";
  readonly path?: string;
  readonly value: unknown;
}

export interface ScimPatchRequest {
  readonly schemas: readonly ["urn:ietf:params:scim:api:messages:2.0:PatchOp"];
  readonly Operations: readonly ScimPatchOperation[];
}

export interface ScimListResponse<T> {
  readonly schemas: readonly [typeof SCIM_LIST_SCHEMA];
  readonly totalResults: number;
  readonly startIndex: number;
  readonly itemsPerPage: number;
  readonly Resources: readonly T[];
}

export interface ScimUserDirectory {
  getUser(tenantId: string, id: string): Promise<ScimUserResource | undefined>;
  getUserByUsername(tenantId: string, userName: string): Promise<ScimUserResource | undefined>;
  createUser(tenantId: string, user: Omit<ScimUserResource, "id" | "meta" | "schemas">): Promise<ScimUserResource>;
  updateUser(tenantId: string, id: string, user: Omit<ScimUserResource, "id" | "meta" | "schemas">): Promise<ScimUserResource>;
  deleteUser(tenantId: string, id: string): Promise<void>;
  listUsers(tenantId: string, options: { startIndex?: number; count?: number; filter?: string }): Promise<ScimListResponse<ScimUserResource>>;
}

export interface ScimListenerOptions {
  readonly directory: ScimUserDirectory;
  readonly onUserDeactivated?: (tenantId: string, userId: string) => Promise<void>;
}

export class ScimListener {
  constructor(private readonly options: ScimListenerOptions) {}

  async getUser(tenantId: string, id: string): Promise<ScimUserResource> {
    const user = await this.options.directory.getUser(tenantId, id);
    if (!user) throw new ApiError("not_found");
    return user;
  }

  async listUsers(tenantId: string, query: { startIndex?: string | number; count?: string | number; filter?: string }): Promise<ScimListResponse<ScimUserResource>> {
    const startIndex = typeof query.startIndex === "number" ? query.startIndex : parseInt(query.startIndex || "1", 10);
    const count = typeof query.count === "number" ? query.count : parseInt(query.count || "100", 10);
    return this.options.directory.listUsers(tenantId, { startIndex, count, filter: query.filter });
  }

  async createUser(tenantId: string, body: Record<string, unknown>): Promise<ScimUserResource> {
    const userName = body.userName;
    if (typeof userName !== "string" || userName.trim().length === 0) {
      throw new ApiError("invalid_request");
    }

    const existing = await this.options.directory.getUserByUsername(tenantId, userName);
    if (existing) {
      throw new ApiError("conflict");
    }

    const emails = Array.isArray(body.emails)
      ? (body.emails as ScimEmail[]).filter((e) => typeof e?.value === "string")
      : [];

    const roles = Array.isArray(body.roles)
      ? (body.roles as ScimRole[]).filter((r) => r?.value)
      : [];

    const active = body.active !== false;

    return this.options.directory.createUser(tenantId, {
      userName,
      externalId: typeof body.externalId === "string" ? body.externalId : undefined,
      name: body.name as ScimName | undefined,
      emails,
      roles,
      active,
    });
  }

  async updateUser(tenantId: string, id: string, body: Record<string, unknown>): Promise<ScimUserResource> {
    const existing = await this.options.directory.getUser(tenantId, id);
    if (!existing) throw new ApiError("not_found");

    const userName = typeof body.userName === "string" ? body.userName : existing.userName;
    const emails = Array.isArray(body.emails) ? (body.emails as ScimEmail[]) : existing.emails;
    const roles = Array.isArray(body.roles) ? (body.roles as ScimRole[]) : existing.roles;
    const active = typeof body.active === "boolean" ? body.active : existing.active;

    const updated = await this.options.directory.updateUser(tenantId, id, {
      userName,
      externalId: typeof body.externalId === "string" ? body.externalId : existing.externalId,
      name: (body.name as ScimName) || existing.name,
      emails,
      roles,
      active,
    });

    if (existing.active && !updated.active && this.options.onUserDeactivated) {
      await this.options.onUserDeactivated(tenantId, id);
    }

    return updated;
  }

  async patchUser(tenantId: string, id: string, patch: ScimPatchRequest): Promise<ScimUserResource> {
    const existing = await this.options.directory.getUser(tenantId, id);
    if (!existing) throw new ApiError("not_found");

    let active = existing.active;
    let roles = [...existing.roles];

    for (const op of patch.Operations) {
      if (op.op === "replace" || op.op === "add") {
        if (op.path === "active" || (typeof op.value === "object" && op.value !== null && "active" in op.value)) {
          const val = op.path === "active" ? op.value : (op.value as Record<string, unknown>).active;
          active = Boolean(val);
        }
        if (op.path === "roles" && Array.isArray(op.value)) {
          roles = op.value as ScimRole[];
        }
      }
    }

    const updated = await this.options.directory.updateUser(tenantId, id, {
      userName: existing.userName,
      externalId: existing.externalId,
      name: existing.name,
      emails: existing.emails,
      roles,
      active,
    });

    if (existing.active && !updated.active && this.options.onUserDeactivated) {
      await this.options.onUserDeactivated(tenantId, id);
    }

    return updated;
  }

  async deleteUser(tenantId: string, id: string): Promise<void> {
    const existing = await this.options.directory.getUser(tenantId, id);
    if (!existing) throw new ApiError("not_found");

    await this.options.directory.deleteUser(tenantId, id);
    if (this.options.onUserDeactivated) {
      await this.options.onUserDeactivated(tenantId, id);
    }
  }
}
