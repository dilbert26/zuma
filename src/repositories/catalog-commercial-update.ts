import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import { withClient, withTransaction, type CatalogPool } from "./database.ts";
import { CatalogUpdatePlanRepository } from "./catalog-update-plan.ts";
import { CatalogUpdateApplicationError, catalogUpdateInstalled } from "./catalog-update-state.ts";
import { requireFreshAdministrator } from "../services/auth/authorization.ts";
import { lockAdministrativeAuthorization } from "./administration.ts";
import type { AdministrationAccess, AdministratorPrincipal } from "../types/administration.ts";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "../config/development-schema.ts";
import { provisionalCatalogEnabled } from "../config/provisional-catalog.ts";
import {
  confirmedUpdateSchema,
  type ConfirmedUpdate,
} from "../services/catalog/commercial-update.ts";
import { digest } from "../services/catalog/import-manifest.ts";
import {
  reviewUpdateRows,
  updateRevision,
  type UpdateSnapshot,
  parseUpdateSheet,
} from "../services/catalog/update-sheet.ts";
import { encodeApprovalCsv } from "../services/catalog/approval-sheet.ts";
import { UPDATE_COLUMNS } from "../services/catalog/update-sheet.ts";
import { formatBolivianos } from "../services/pricing/money.ts";

const sha = z.string().regex(/^[a-f0-9]{64}$/);
const identity = z.strictObject({ batchId: z.uuid(), expectedSha256: sha });
const confirmation = identity.extend({
  text: z.string().max(2000000),
  confirm: z.literal(true),
  valuesConfirmed: z.literal(true),
  identityConfirmed: z.boolean(),
  photoConfirmed: z.boolean(),
});
type StoredBatch = {
  id: string;
  administrator_id: string;
  request_sha256: string;
  plan_sha256: string;
  payload: unknown;
  confirmed_at: Date | string;
};
function fail(reason: string, message?: string): never {
  throw new CatalogUpdateApplicationError(reason, message);
}
async function target(c: PoolClient) {
  if (!provisionalCatalogEnabled()) {
    fail("development_only");
  }
  const r = (
    await c.query(
      "SELECT current_database() AS database,current_user AS role,obj_description('zuma'::regnamespace,'pg_namespace')::jsonb AS marker,obj_description(to_regclass('zuma.catalog_commercial_approvals'),'pg_class') AS approvals,s.ssl,s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()",
    )
  ).rows[0];
  if (
    !r ||
    r.database !== "postgres" ||
    r.role !== "zuma_app" ||
    digest(r.marker) !== digest(JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER)) ||
    r.approvals !== "zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula" ||
    r.ssl !== true ||
    r.version !== "TLSv1.3"
  ) {
    fail("target_invalid");
  }
  if (!(await catalogUpdateInstalled(c))) {
    fail(
      "migration_required",
      "La migración 0010 está pendiente de autorización y aplicación. No se modificaron datos",
    );
  }
}
async function claim(c: PoolClient, id: string) {
  if (
    (
      await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked", [
        "catalog-update:" + id,
      ])
    ).rows[0]?.locked !== true
  ) {
    fail("busy", "El lote está ocupado. Consulta su estado antes de reintentar");
  }
}
async function batch(
  c: PoolClient,
  actor: AdministratorPrincipal,
  id: string,
  hash?: string,
): Promise<StoredBatch> {
  const record = (
    await c.query<StoredBatch>(
      "SELECT id,administrator_id,request_sha256,plan_sha256,payload,confirmed_at FROM zuma.catalog_update_batches WHERE id=$1",
      [id],
    )
  ).rows[0];
  if (
    !record ||
    record.administrator_id !== actor.administratorId ||
    (hash && record.plan_sha256 !== hash)
  ) {
    fail("batch_identity", "No se pudo verificar el lote de este administrador");
  }
  confirmedUpdateSchema.parse(record.payload);
  return record;
}
async function receipt(c: PoolClient, record: StoredBatch) {
  const payload = confirmedUpdateSchema.parse(record.payload);
  const events = (
    await c.query(
      "SELECT operation_id,variant_id,sku,intent,before_data,after_data,proof,version,created_at FROM zuma.catalog_variant_updates WHERE batch_id=$1 ORDER BY variant_id",
      [record.id],
    )
  ).rows;
  if (
    events.length &&
    (events.length !== payload.rows.length ||
      events.some(
        (e) =>
          !payload.rows.some(
            (r) => r.input.operationId === e.operation_id && r.input.variantId === e.variant_id,
          ),
      ))
  ) {
    fail("partial_history");
  }
  for (const event of events) {
    const row = payload.rows.find((r) => r.input.operationId === event.operation_id)!;
    const proposed = reviewUpdateRows([row.input], [row.before])[0].proposed;
    const after = {
      ...row.before,
      ...proposed,
      dataState: row.input.intent === "COMERCIAL" ? "COMERCIAL_DEFINITIVO" : row.before.dataState,
    };
    if (
      event.sku !== row.input.sku ||
      event.intent !== row.input.intent ||
      digest(event.before_data) !== digest(row.before) ||
      digest(event.after_data) !== digest(after) ||
      digest(event.proof) !== digest(row.proof)
    ) {
      fail("history_integrity");
    }
  }
  return {
    purpose: "catalog_update_batch" as const,
    batchId: record.id,
    planSha256: record.plan_sha256,
    confirmedAt: new Date(record.confirmed_at).toISOString(),
    applied: events.length === payload.rows.length,
    count: payload.rows.length,
    rows: payload.rows.map((r) => ({ ...r, before: r.before })),
    history: events,
    recovery:
      "Usa los valores anteriores para preparar otro CSV con revisión vigente. No restaures reservas ni sobrescribas movimientos posteriores automáticamente",
  };
}
/** Confirmación durable y aplicación atómica. Ninguna llamada externa dentro de la transacción. */
export class CatalogCommercialUpdateRepository {
  private readonly pool: CatalogPool;
  private readonly plans: CatalogUpdatePlanRepository;
  constructor(pool: CatalogPool) {
    this.pool = pool;
    this.plans = new CatalogUpdatePlanRepository(pool);
  }
  private actor(access: AdministrationAccess) {
    if (!provisionalCatalogEnabled()) {
      fail("development_only");
    }
    return requireFreshAdministrator(access);
  }
  async confirm(access: AdministrationAccess, value: unknown) {
    const actor = await this.actor(access),
      input = confirmation.parse(value);
    const parsed = parseUpdateSheet(input.text);
    if (parsed.errors.length || !parsed.rows.length) {
      fail("invalid_sheet");
    }
    const requestHash = digest({
      rows: parsed.rows,
      plan: input.expectedSha256,
      valuesConfirmed: input.valuesConfirmed,
      identityConfirmed: input.identityConfirmed,
      photoConfirmed: input.photoConfirmed,
    });
    return withTransaction(this.pool, async (c) => {
      await c.query("SET LOCAL transaction_timeout = '20s'");
      await target(c);
      await lockAdministrativeAuthorization(c, actor);
      await claim(c, input.batchId);
      const prior = (
        await c.query(
          "SELECT id,administrator_id,request_sha256,plan_sha256,payload,confirmed_at FROM zuma.catalog_update_batches WHERE id=$1",
          [input.batchId],
        )
      ).rows[0] as StoredBatch | undefined;
      if (prior) {
        if (
          prior.administrator_id !== actor.administratorId ||
          prior.request_sha256 !== requestHash
        ) {
          fail("batch_conflict");
        }
        return receipt(c, prior);
      }
      const prepared = await this.plans.prepareClient(c, actor, input.text),
        p = prepared.preview;
      if (p.errors.length || p.blockers?.length || p.planSha256 !== input.expectedSha256) {
        fail(
          "changed",
          "La propuesta tiene incidencias o cambió. Descarga y revisa una plantilla actual",
        );
      }
      if (
        parsed.rows.some((r) => r.intent === "COMERCIAL") &&
        (!input.identityConfirmed ||
          (prepared.parsed.rows.some(
            (r) => r.intent === "COMERCIAL" && prepared.proofs.get(r.variantId)?.photoId !== null,
          ) &&
            !input.photoConfirmed))
      ) {
        fail(
          "commercial_confirmation",
          "Confirma expresamente la identidad y las fotografías auténticas presentes; los productos sin foto pueden usar el marcador provisional",
        );
      }
      const payload = confirmedUpdateSchema.parse({
        valuesConfirmed: true,
        identityConfirmed: input.identityConfirmed,
        photoConfirmed: input.photoConfirmed,
        rows: prepared.parsed.rows.map((row) => ({
          input: row,
          before: prepared.records.find((r) => r.variantId === row.variantId),
          proof: prepared.proofs.get(row.variantId) ?? null,
        })),
      });
      if (Buffer.byteLength(JSON.stringify(payload)) > 1500000) {
        fail("batch_size");
      }
      if (
        (
          await c.query(
            "INSERT INTO zuma.catalog_update_batches(id,administrator_id,request_sha256,plan_sha256,payload) VALUES($1,$2,$3,$4,$5)",
            [
              input.batchId,
              actor.administratorId,
              requestHash,
              input.expectedSha256,
              JSON.stringify(payload),
            ],
          )
        ).rowCount !== 1
      ) {
        fail("confirmation_failed");
      }
      return receipt(c, await batch(c, actor, input.batchId, input.expectedSha256));
    });
  }
  async status(access: AdministrationAccess, value: unknown) {
    const actor = await this.actor(access),
      input = identity.parse(value);
    return withClient(this.pool, async (c) => {
      await target(c);
      return receipt(c, await batch(c, actor, input.batchId, input.expectedSha256));
    });
  }
  async history(access: AdministrationAccess) {
    const actor = await this.actor(access);
    return withClient(this.pool, async (c) => {
      await target(c);
      return {
        batches: (
          await c.query(
            'SELECT b.id AS "batchId",b.plan_sha256 AS "planSha256",b.confirmed_at AS "confirmedAt",jsonb_array_length(b.payload->\'rows\') AS count,(SELECT count(*)::int FROM zuma.catalog_variant_updates u WHERE u.batch_id=b.id) AS appliedCount FROM zuma.catalog_update_batches b WHERE b.administrator_id=$1 ORDER BY b.confirmed_at DESC,b.id LIMIT 20',
            [actor.administratorId],
          )
        ).rows,
      };
    });
  }
  async apply(access: AdministrationAccess, value: unknown) {
    const actor = await this.actor(access),
      input = identity.extend({ apply: z.literal(true) }).parse(value);
    return withTransaction(this.pool, async (c) => {
      await c.query("SET LOCAL transaction_timeout = '20s'");
      await target(c);
      await lockAdministrativeAuthorization(c, actor);
      await claim(c, input.batchId);
      const stored = await batch(c, actor, input.batchId, input.expectedSha256),
        prior = await receipt(c, stored);
      if (prior.applied) {
        return { ...prior, reused: true };
      }
      const payload = confirmedUpdateSchema.parse(stored.payload),
        ids = payload.rows.map((r) => r.input.variantId),
        products = [...new Set(payload.rows.map((r) => r.before.productId))];
      await c.query(
        "SELECT id FROM zuma.products WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [products],
      );
      if (
        (
          await c.query(
            "SELECT id FROM zuma.product_creation_operations WHERE product_id=ANY($1::uuid[]) AND state='pending' LIMIT 1",
            [products],
          )
        ).rows.length
      ) {
        fail(
          "creation_pending",
          "Recupera primero la creación pendiente del producto. No se aplicó el lote",
        );
      }
      await c.query(
        "SELECT id FROM zuma.product_variants WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [ids],
      );
      await c.query(
        "SELECT variant_id FROM zuma.inventory_balances WHERE variant_id=ANY($1::uuid[]) ORDER BY variant_id FOR UPDATE",
        [ids],
      );
      await c.query(
        "SELECT id FROM zuma.brands WHERE id IN(SELECT brand_id FROM zuma.products WHERE id=ANY($1::uuid[])) ORDER BY id FOR SHARE",
        [products],
      );
      await c.query(
        "SELECT id FROM zuma.categories WHERE id IN(SELECT category_id FROM zuma.products WHERE id=ANY($1::uuid[])) ORDER BY id FOR SHARE",
        [products],
      );
      await c.query(
        "SELECT id FROM zuma.catalog_source_items WHERE product_id=ANY($1::uuid[]) ORDER BY id FOR SHARE",
        [products],
      );
      // Reutiliza la misma validación y proyección que vio el administrador, después de bloquear.
      const text = await this.reconstructCsv(payload);
      const prepared = await this.plans.prepareClient(c, actor, text),
        p = prepared.preview;
      if (p.errors.length || p.blockers?.length || p.planSha256 !== stored.plan_sha256) {
        fail(
          "changed",
          "El lote quedó desactualizado. No se aplicó ninguna fila. Prepara otra revisión",
        );
      }
      for (const row of payload.rows) {
        const current = prepared.records.find((r) => r.variantId === row.input.variantId);
        if (
          !current ||
          updateRevision(current) !== updateRevision(row.before) ||
          digest(prepared.proofs.get(row.input.variantId) ?? null) !== digest(row.proof)
        ) {
          fail("changed");
        }
      }
      const collisions = (
        await c.query(
          "SELECT operation_id FROM zuma.catalog_variant_updates WHERE operation_id=ANY($1::uuid[]) UNION ALL SELECT operation_id FROM zuma.inventory_movements WHERE operation_id=ANY($1::uuid[]) UNION ALL SELECT operation_id FROM zuma.catalog_commercial_approvals WHERE operation_id=ANY($1::uuid[])",
          [payload.rows.map((r) => r.input.operationId)],
        )
      ).rows;
      if (collisions.length) {
        fail(
          "operation_conflict",
          "Una operación ya pertenece a otro registro. Descarga una plantilla nueva; no se aplicó ninguna fila",
        );
      }
      const versions = (
        await c.query(
          "SELECT variant_id,max(version)::int AS version FROM zuma.catalog_variant_updates WHERE variant_id=ANY($1::uuid[]) GROUP BY variant_id",
          [ids],
        )
      ).rows;
      const changes = payload.rows.map((row) => {
        const reviewed = reviewUpdateRows([row.input], [row.before])[0];
        const after: UpdateSnapshot = {
          ...row.before,
          ...reviewed.proposed,
          dataState:
            row.input.intent === "COMERCIAL" ? "COMERCIAL_DEFINITIVO" : row.before.dataState,
        };
        return {
          operation_id: row.input.operationId,
          batch_id: stored.id,
          variant_id: row.before.variantId,
          sku: row.before.sku,
          version: (versions.find((v) => v.variant_id === row.before.variantId)?.version ?? 0) + 1,
          intent: row.input.intent,
          reason: row.input.reason,
          before_data: row.before,
          after_data: after,
          proof: row.proof,
          price: after.price,
          cost: after.cost,
          physical: after.physical,
          reserved: row.before.reserved,
          stock_changed: after.physical !== row.before.physical,
          movement_id: randomUUID(),
          audit_id: randomUUID(),
          request_hash: digest({ batchId: stored.id, input: row.input }),
          changed_fields: [
            ...(after.price !== row.before.price ? ["regularPriceCents"] : []),
            ...(after.cost !== row.before.cost ? ["acquisitionCostCents"] : []),
          ],
        };
      });
      await this.persist(c, actor, changes);
      await target(c);
      await lockAdministrativeAuthorization(c, actor);
      const completed = await receipt(c, stored);
      if (!completed.applied) {
        fail("application_incomplete");
      }
      return { ...completed, reused: false };
    });
  }
  private async reconstructCsv(payload: ConfirmedUpdate) {
    return encodeApprovalCsv([
      UPDATE_COLUMNS,
      ...payload.rows.map(({ input: r }) => [
        "SI",
        r.operationId,
        r.sku,
        r.variantId,
        r.revision,
        "",
        "",
        "",
        "",
        "",
        "",
        r.price === null ? "" : formatBolivianos(BigInt(r.price)),
        r.cost === null ? "" : formatBolivianos(BigInt(r.cost)),
        r.physical === null ? "" : String(r.physical),
        r.intent,
        r.reason,
      ]),
    ]);
  }
  private async persist(
    c: PoolClient,
    actor: AdministratorPrincipal,
    rows: Record<string, unknown>[],
  ) {
    const packed = JSON.stringify(rows),
      stockCount = rows.filter((r) => r.stock_changed).length;
    const updated = await c.query(
      "UPDATE zuma.product_variants v SET regular_price_cents=x.price,acquisition_cost_cents=x.cost FROM jsonb_to_recordset($1::jsonb) AS x(variant_id uuid,price bigint,cost bigint) WHERE v.id=x.variant_id",
      [packed],
    );
    if (updated.rowCount !== rows.length) {
      fail("variant_count");
    }
    const balances = await c.query(
      "UPDATE zuma.inventory_balances i SET physical=x.physical,updated_at=now() FROM jsonb_to_recordset($1::jsonb) AS x(variant_id uuid,physical integer,stock_changed boolean) WHERE i.variant_id=x.variant_id AND x.stock_changed",
      [packed],
    );
    if (balances.rowCount !== stockCount) {
      fail("stock_count");
    }
    const history = await c.query(
      "INSERT INTO zuma.catalog_variant_updates(operation_id,batch_id,variant_id,version,sku,intent,reason,before_data,after_data,proof) SELECT operation_id,batch_id,variant_id,version,sku,intent,reason,before_data,after_data,proof FROM jsonb_to_recordset($1::jsonb) AS x(operation_id uuid,batch_id uuid,variant_id uuid,version integer,sku text,intent text,reason text,before_data jsonb,after_data jsonb,proof jsonb)",
      [packed],
    );
    if (history.rowCount !== rows.length) {
      fail("history_count");
    }
    const movements = await c.query(
      "INSERT INTO zuma.inventory_movements(id,operation_id,request_sha256,variant_id,order_id,kind,previous_physical,physical,previous_reserved,reserved,reason,administrator_id) SELECT movement_id,operation_id,request_hash,variant_id,NULL,'adjustment',(before_data->>'physical')::integer,physical,reserved,reserved,reason,$2 FROM jsonb_to_recordset($1::jsonb) AS x(movement_id uuid,operation_id uuid,request_hash text,variant_id uuid,before_data jsonb,physical integer,reserved integer,reason text,stock_changed boolean) WHERE stock_changed",
      [packed, actor.administratorId],
    );
    if (movements.rowCount !== stockCount) {
      fail("movement_count");
    }
    const audited = await c.query(
      "INSERT INTO zuma.admin_audit_events(id,administrator_id,entity,entity_id,operation,changed_fields) SELECT audit_id,$2,'variant',variant_id,'update',ARRAY(SELECT jsonb_array_elements_text(changed_fields)) FROM jsonb_to_recordset($1::jsonb) AS x(audit_id uuid,variant_id uuid,changed_fields jsonb) WHERE jsonb_array_length(changed_fields)>0",
      [packed, actor.administratorId],
    );
    if (audited.rowCount !== rows.filter((r) => (r.changed_fields as string[]).length).length) {
      fail("audit_count");
    }
  }
}
