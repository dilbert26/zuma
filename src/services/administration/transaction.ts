import "server-only";
import type { PoolClient } from "pg";
import { withTransaction, type CatalogPool } from "../../repositories/database.ts";
import { appendAdministratorAudit } from "../../repositories/administration.ts";
import { adminAuditSchema } from "../../schemas/auth.ts";
import type { AdministrationAccess } from "../../types/administration.ts";
import { requireAdministrator } from "../auth/authorization.ts";

/**
 * El trabajo debe utilizar exclusivamente el cliente recibido.
 * No invocar aquí métodos CatalogRepository que abren/confirman su propia transacción.
 * Su integración con CRUD pertenece a la etapa posterior, no está activada en 3.1.
 */
export async function withAdministrativeTransaction<T>(
  pool: CatalogPool,
  access: AdministrationAccess,
  change: unknown,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const actor = await requireAdministrator(access);
  const input = adminAuditSchema.parse(change);
  return withTransaction(pool, async (client) => {
    const result = await work(client);
    await appendAdministratorAudit(client, actor.administratorId, input);
    return result;
  });
}
