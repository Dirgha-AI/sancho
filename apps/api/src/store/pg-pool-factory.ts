import type {
  DeletionPostgresClient,
  DeletionPostgresPool,
  DeletionPostgresQueryResult,
} from "./postgres-deletion-request-store.js";

/**
 * node-postgres pool factory (E5-T4 PR6a). The `pg` driver is loaded by
 * dynamic import at pool-creation time — never at module load — so builds
 * and unit tests run without it, and a missing driver fails closed with
 * `PgDriverMissingError` naming the install step instead of silently
 * falling back to another store. The returned pool adapts the driver's
 * Pool/Client to the structural `DeletionPostgresPool` seam the deletion
 * register uses; the connection string is a credential and is never logged
 * or echoed into an error message.
 */

export class PgDriverMissingError extends Error {
  readonly code = "pg_driver_missing" as const;

  constructor() {
    super("pg driver not installed: install it with `npm install pg@8.23.1 -w @sancho/api`");
    this.name = "PgDriverMissingError";
  }
}

interface PgQueryLikeResult {
  readonly rows: readonly unknown[];
  readonly rowCount: number | null;
}

interface PgClientLike {
  query(text: string, params?: readonly unknown[]): Promise<PgQueryLikeResult>;
  release(): void;
}

export interface PgPoolLike {
  connect(): Promise<PgClientLike>;
  query(text: string, params?: readonly unknown[]): Promise<PgQueryLikeResult>;
  end(): Promise<void>;
}

export interface PgModuleShape {
  readonly Pool: new (config: { readonly connectionString: string }) => PgPoolLike;
}

/** Injectable module loader, so tests can prove the missing-driver branch without uninstalling `pg`. */
export type PgModuleImporter = (specifier: string) => Promise<unknown>;

const defaultImporter: PgModuleImporter = (specifier) => import(specifier);

function isModuleNotFound(error: unknown): boolean {
  if (typeof error !== "object" || error === null || !("code" in error)) return false;
  const code = (error as { readonly code?: unknown }).code;
  return code === "ERR_MODULE_NOT_FOUND" || code === "MODULE_NOT_FOUND";
}

/** Loads the `pg` module dynamically; a missing driver becomes the typed `PgDriverMissingError`. */
export async function loadPgModule(importer: PgModuleImporter = defaultImporter): Promise<PgModuleShape> {
  let loaded: unknown;
  try {
    loaded = await importer("pg");
  } catch (error) {
    if (isModuleNotFound(error)) throw new PgDriverMissingError();
    throw error;
  }
  const namespace = loaded as { readonly Pool?: unknown; readonly default?: { readonly Pool?: unknown } } | null;
  const candidate: unknown = namespace?.Pool ?? namespace?.default?.Pool;
  if (typeof candidate !== "function") {
    throw new Error("pg driver module does not export a Pool constructor");
  }
  return { Pool: candidate as PgModuleShape["Pool"] };
}

/** Shape check only (no value is ever returned or logged): postgres URL with host and database name. */
export function isPgConnectionString(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      (url.protocol === "postgres:" || url.protocol === "postgresql:") &&
      url.hostname.length > 0 &&
      url.pathname.length > 1
    );
  } catch {
    return false;
  }
}

export interface PgPoolHandle extends DeletionPostgresPool {
  /** Drains and closes the underlying driver pool. */
  end(): Promise<void>;
}

function adaptResult<R>(result: PgQueryLikeResult): DeletionPostgresQueryResult<R> {
  // node-postgres returns an ARRAY of results for a multi-statement simple
  // query (the schema-apply path sends a whole DDL file as one string); the
  // adapted seam is single-result, so take the last statement's result.
  const raw: unknown = result;
  const single = (Array.isArray(raw) ? raw[raw.length - 1] : raw) as PgQueryLikeResult | undefined;
  const rows = (single?.rows ?? []) as readonly R[];
  return { rows, rowCount: single?.rowCount ?? rows.length };
}

/**
 * Builds a pool for `connectionString` (validated, never stored in errors).
 * `pgModule` is injectable for tests; production callers omit it and get the
 * dynamically loaded driver. Pool creation itself opens no connection —
 * the driver connects lazily on first use.
 */
export async function createPgPool(
  connectionString: string,
  pgModule?: PgModuleShape,
): Promise<PgPoolHandle> {
  const trimmed = connectionString.trim();
  if (!isPgConnectionString(trimmed)) {
    throw new Error(
      "pg connection string must be a postgres:// or postgresql:// URL with a host and database name",
    );
  }
  const { Pool } = pgModule ?? (await loadPgModule());
  const pool = new Pool({ connectionString: trimmed });
  const handle: PgPoolHandle = {
    async connect(): Promise<DeletionPostgresClient> {
      const client = await pool.connect();
      return {
        query: async <R = Record<string, unknown>>(
          text: string,
          params?: readonly unknown[],
        ): Promise<DeletionPostgresQueryResult<R>> =>
          adaptResult<R>(await client.query(text, params === undefined ? undefined : [...params])),
        release(): void {
          client.release();
        },
      };
    },
    async query<R = Record<string, unknown>>(
      text: string,
      params?: readonly unknown[],
    ): Promise<DeletionPostgresQueryResult<R>> {
      return adaptResult<R>(await pool.query(text, params === undefined ? undefined : [...params]));
    },
    async end(): Promise<void> {
      await pool.end();
    },
  };
  return handle;
}
