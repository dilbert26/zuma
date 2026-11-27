import "server-only";
import type { Pool, PoolClient } from "pg";

export type CatalogPool = Pick<Pool, "connect">;
export type RepositoryErrorCode =
  | "not_found"
  | "conflict"
  | "invalid_reference"
  | "constraint_violation"
  | "publication_invalid"
  | "variant_limit"
  | "storage_error"
  | "transaction_failed"
  | "creation_pending"
  | "creation_busy"
  | "creation_conflict"
  | "creation_incomplete"
  | "creation_forbidden"
  | "creation_not_found"
  | "creation_unavailable";
// Códigos controlados del nuevo flujo; conservan ROLLBACK y COMMIT incierto.

/** No adjunta SQL, parámetros, detalles del controlador ni el error original. */
export class RepositoryError extends Error {
  readonly code: RepositoryErrorCode;
  constructor(code: RepositoryErrorCode) {
    super("No se pudo completar la operación del catálogo");
    this.code = code;
    this.name = "RepositoryError";
  }
}

function controlledError(error: unknown): RepositoryError {
  if (error instanceof RepositoryError) {
    return error;
  }
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : null;
  if (code === "23505") {
    return new RepositoryError("conflict");
  }
  if (code === "23503") {
    return new RepositoryError("invalid_reference");
  }
  if (code === "23514" || code === "23502" || code === "22003") {
    return new RepositoryError("constraint_violation");
  }
  return new RepositoryError("storage_error");
}

async function acquire(pool: CatalogPool): Promise<PoolClient> {
  try {
    return await pool.connect();
  } catch {
    throw new RepositoryError("storage_error");
  }
}

export async function withClient<T>(
  pool: CatalogPool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await acquire(pool);
  try {
    return await work(client);
  } catch (error) {
    throw controlledError(error);
  } finally {
    client.release();
  }
}

/** BEGIN, trabajo, COMMIT/ROLLBACK sobre el mismo cliente; nunca pool.query. */
export async function withTransaction<T>(
  pool: CatalogPool,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await acquire(pool);
  let begun = false;
  let committing = false;
  let discard = false;
  try {
    await client.query("BEGIN");
    begun = true;
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SET LOCAL statement_timeout = '10s'");
    const result = await work(client);
    committing = true;
    const commit = await client.query("COMMIT");
    if (commit.command !== "COMMIT") {
      throw new RepositoryError("transaction_failed");
    }
    begun = false;
    return result;
  } catch (error) {
    discard = !begun || committing;
    if (begun) {
      try {
        await client.query("ROLLBACK");
      } catch {
        discard = true;
        throw new RepositoryError("transaction_failed");
      }
    }
    throw controlledError(error);
  } finally {
    client.release(discard);
  }
}
