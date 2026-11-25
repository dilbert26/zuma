import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  administratorBindingSchema,
  authenticationIdSchema,
  adminAuditSchema,
} from "../schemas/auth.ts";
import type { AdministratorBinding, AdminAuditChange } from "../types/administration.ts";

type AdministrationClient = Pick<PoolClient, "query">;

export async function readAdministratorBinding(
  client: AdministrationClient,
  identifier: string,
): Promise<AdministratorBinding | null> {
  const id = authenticationIdSchema.parse(identifier);
  const result = await client.query<Record<string, unknown>>(
    'SELECT user_id AS "userId",enabled FROM zuma.admin_identity WHERE singleton=true AND user_id=$1',
    [id],
  );
  return result.rows[0] ? administratorBindingSchema.parse(result.rows[0]) : null;
}

/** No admite valores anteriores/nuevos ni metadatos arbitrarios que puedan contener secretos. */
export async function appendAdministratorAudit(
  client: AdministrationClient,
  administratorId: string,
  change: AdminAuditChange,
): Promise<void> {
  const actor = authenticationIdSchema.parse(administratorId);
  const input = adminAuditSchema.parse(change);
  const result = await client.query(
    `INSERT INTO zuma.admin_audit_events
      (id,administrator_id,entity,entity_id,operation,changed_fields)
     VALUES ($1,$2,$3,$4,$5,$6)`,
    [randomUUID(), actor, input.entity, input.entityId, input.operation, input.changedFields],
  );
  if (result.rowCount !== 1) {
    throw new Error("No se pudo registrar la auditoría administrativa");
  }
}
