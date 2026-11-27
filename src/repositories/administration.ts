import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import {
  administratorBindingSchema,
  authenticationIdSchema,
  adminAuditSchema,
} from "../schemas/auth.ts";
import type { AdministratorBinding, AdminAuditChange } from "../types/administration.ts";
import type { AdministratorPrincipal } from "../types/administration.ts";
import { RepositoryError } from "./database.ts";

type AdministrationClient = Pick<PoolClient, "query">;

export async function assertNoPendingCreation(client: AdministrationClient, id: string) {
  const result = await client.query(
    "SELECT id FROM zuma.product_creation_operations WHERE product_id=$1 AND state='pending'",
    [id],
  );
  if (result.rows.length) {
    throw new RepositoryError("creation_pending");
  }
}

export async function lockAdministrativeAuthorization(
  client: PoolClient,
  actor: AdministratorPrincipal,
) {
  const result = await client.query<{ allowed: boolean }>(
    `SELECT true AS allowed
    FROM zuma.admin_identity i JOIN zuma.admin_auth_session s ON s.user_id=i.user_id
    WHERE i.singleton=true AND i.enabled AND i.user_id=$1 AND s.id=$2
    AND s.created_at<=now() AND s.expires_at>now() AND s.created_at>now()-interval '8 hours'
    FOR SHARE OF s`,
    [actor.administratorId, actor.sessionId],
  );
  if (result.rows[0]?.allowed !== true) {
    throw new RepositoryError("constraint_violation");
  }
}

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
