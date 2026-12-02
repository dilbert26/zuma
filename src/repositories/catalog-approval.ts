import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { withClient, withTransaction, RepositoryError, type CatalogPool } from "./database.ts";
import { lockAdministrativeAuthorization, appendAdministratorAudit } from "./administration.ts";
import { CatalogRepository } from "./catalog.ts";
import {
  catalogApprovalBatchSchema,
  type CatalogApproval,
  type ApprovalFilters,
} from "../schemas/catalog-approval.ts";
import { requireAdministrator, requireFreshAdministrator } from "../services/auth/authorization.ts";
import type { AdministrationAccess, AdministratorPrincipal } from "../types/administration.ts";
import type { CatalogReviewResult } from "../types/catalog-approval.ts";
import {
  reviewRecord,
  filterReviewRows,
  type ReviewRecord,
} from "../services/catalog/commercial-review.ts";
import { digest } from "../services/catalog/import-manifest.ts";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "../config/development-schema.ts";
import { catalogUpdateInstalled, readCommercialStates } from "./catalog-update-state.ts";
import { updateSnapshotSchema } from "../services/catalog/update-sheet.ts";
import { PROVISIONAL_PLACEHOLDER_KEY } from "../config/provisional-catalog.ts";
import { PHOTO_BASE, PHOTO_BUCKET } from "../schemas/product-photos.ts";
const placeholderImage = `${PHOTO_BASE}/object/public/${PHOTO_BUCKET}/${PROVISIONAL_PLACEHOLDER_KEY}`;

export class CatalogApprovalError extends RepositoryError {
  readonly reason:
    | "unavailable"
    | "changed"
    | "issues"
    | "already_approved"
    | "photo"
    | "taxonomy"
    | "identity"
    | "busy";
  constructor(reason: CatalogApprovalError["reason"]) {
    super("constraint_violation");
    this.reason = reason;
  }
}
const approvalMarker = "zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula";
async function target(client: PoolClient) {
  const row = (
    await client.query(`SELECT current_database() AS database,current_user AS role,
    obj_description('zuma'::regnamespace,'pg_namespace')::jsonb AS marker,
    obj_description(to_regclass('zuma.catalog_commercial_approvals'),'pg_class') AS extension,
    s.ssl,s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()`)
  ).rows[0];
  if (
    !row ||
    row.database !== "postgres" ||
    row.role !== "zuma_app" ||
    row.marker?.purpose !== "zuma-development" ||
    row.marker.projectRef !== "emdbwbiybqbotwdtlula" ||
    row.marker.contractVersion !== 7 ||
    digest(row.marker) !== digest(JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER)) ||
    row.ssl !== true ||
    row.version !== "TLSv1.3"
  ) {
    throw new CatalogApprovalError("unavailable");
  }
  if (row.extension !== null && row.extension !== approvalMarker) {
    throw new CatalogApprovalError("unavailable");
  }
  return row.extension === approvalMarker;
}
export async function readCatalogReviewRecords(
  client: PoolClient,
  enabled: boolean,
  sourceId?: string,
  productIds?: string[],
): Promise<ReviewRecord[]> {
  return (
    await client.query<ReviewRecord>(
      `SELECT s.id AS source_id,s.product_id,s.request_sha256,s.brand,s.commercial_code,s.specifications,s.evidence,
    p.name,p.status,p.brand_id,p.category_id,p.primary_image_url,c.name AS category,b.is_active AS brand_active,c.is_active AS category_active,
    (SELECT jsonb_build_object('id',ph.id,'url','https://emdbwbiybqbotwdtlula.supabase.co/storage/v1/object/public/zuma-product-images/'||ph.object_key,'sha256',ph.sha256,'width',ph.width,'height',ph.height)
      FROM zuma.product_photos ph WHERE ph.product_id=p.id AND ph.state='attached' AND ph.position=0) AS photo,
    coalesce((SELECT jsonb_agg(jsonb_build_object('id',v.id,'sku',v.sku,'label',v.label,'cost',v.acquisition_cost_cents::text,'price',v.regular_price_cents::text,'active',v.is_active,'mode',v.availability_mode,'physical',coalesce(i.physical,0),'reserved',coalesce(i.reserved,0)) ORDER BY v.id)
      FROM zuma.product_variants v LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.product_id=p.id),'[]'::jsonb) AS variants,
    ${enabled ? "(SELECT jsonb_build_object('operation_id',a.operation_id,'request_sha256',a.request_sha256,'administrator_id',a.administrator_id,'variant_id',a.variant_id,'provisional',a.decision ? 'provisional') FROM zuma.catalog_commercial_approvals a WHERE a.source_id=s.id)" : "null::jsonb"} AS approval
    FROM zuma.catalog_source_items s JOIN zuma.products p ON p.id=s.product_id JOIN zuma.brands b ON b.id=p.brand_id JOIN zuma.categories c ON c.id=p.category_id
    WHERE s.state='imported' AND ($1::uuid IS NULL OR s.id=$1) AND ($2::uuid[] IS NULL OR p.id=ANY($2)) ORDER BY s.brand,s.commercial_code,s.id LIMIT 2001`,
      [sourceId ?? null, productIds ?? null],
    )
  ).rows;
}
export function validateApproval(record: ReviewRecord, input: CatalogApproval) {
  const row = reviewRecord(record);
  if (
    record.source_id !== input.sourceId ||
    record.commercial_code !== input.commercialCode ||
    record.brand !== input.brand
  ) {
    throw new CatalogApprovalError("identity");
  }
  if (row.issues.length) {
    throw new CatalogApprovalError("issues");
  }
  if (row.revision !== input.revision) {
    throw new CatalogApprovalError("changed");
  }
  if (record.status !== "draft" || record.variants.length) {
    throw new CatalogApprovalError("already_approved");
  }
  if (input.photoApproved && !row.photo) {
    throw new CatalogApprovalError("photo");
  }
  if (
    input.publish &&
    record.primary_image_url !== null &&
    record.primary_image_url !== placeholderImage &&
    (!row.photo || !input.photoApproved)
  ) {
    throw new CatalogApprovalError("photo");
  }
  if (input.publish && !row.taxonomyActive && !input.activateTaxonomies) {
    throw new CatalogApprovalError("taxonomy");
  }
  return row;
}
export class CatalogApprovalRepository {
  private pool: CatalogPool;
  constructor(pool: CatalogPool) {
    this.pool = pool;
  }
  async list(
    access: AdministrationAccess,
    filters: Partial<ApprovalFilters>,
  ): Promise<CatalogReviewResult> {
    await requireAdministrator(access);
    return withClient(this.pool, async (client) => {
      const approvalEnabled = await target(client),
        raw = await readCatalogReviewRecords(client, approvalEnabled);
      if (raw.length > 2000) {
        throw new CatalogApprovalError("unavailable");
      }
      if (await catalogUpdateInstalled(client)) {
        const snapshots = raw.flatMap((r) =>
          r.variants.map((value) => {
            const v = value as {
              id: string;
              sku: string;
              label: string;
              price: string;
              cost: string;
              physical: number;
              reserved: number;
              mode: string;
              active: boolean;
            };
            return updateSnapshotSchema.parse({
              variantId: v.id,
              productId: r.product_id,
              sku: v.sku,
              label: v.label,
              name: r.name,
              price: v.price,
              cost: v.cost,
              physical: v.physical,
              reserved: v.reserved,
              mode: v.mode,
              active: v.active,
              status: r.status,
              dataState: r.approval?.provisional
                ? "PROVISIONAL_DE_PRUEBA"
                : "APROBACION_COMERCIAL_REGISTRADA",
            });
          }),
        );
        const states = await readCommercialStates(client, snapshots, raw, true);
        for (const record of raw) {
          const variants = states.snapshots.filter((v) => v.productId === record.product_id);
          if (record.approval) {
            record.approval.definitive =
              variants.length > 0 && variants.every((v) => v.dataState === "COMERCIAL_DEFINITIVO");
          }
        }
      }
      const rows = raw.map(reviewRecord),
        selected = filterReviewRows(rows, filters),
        page = filters.page ?? 1;
      return {
        items: selected.slice((page - 1) * 25, page * 25),
        total: selected.length,
        page,
        hasMore: page * 25 < selected.length,
        categories: [...new Set(rows.map((r) => r.category))].sort(),
        approvalEnabled,
        summary: {
          total: rows.length,
          photographed: rows.filter((r) => r.photo).length,
          approved: rows.filter((r) => r.approved && !r.provisional).length,
          provisional: rows.filter((r) => r.provisional).length,
          issues: rows.filter((r) => r.issues.length).length,
        },
      };
    });
  }
  async preview(access: AdministrationAccess, value: unknown) {
    const actor = await requireFreshAdministrator(access);
    const input = catalogApprovalBatchSchema.parse(value);
    return withClient(this.pool, async (client) => {
      const enabled = await target(client);
      const results = [];
      for (const row of input.rows) {
        const record = (await readCatalogReviewRecords(client, enabled, row.sourceId))[0];
        if (!record) {
          throw new CatalogApprovalError("identity");
        }
        if (record.approval) {
          if (
            record.approval.operation_id !== row.operationId ||
            record.approval.request_sha256 !== digest(row) ||
            record.approval.administrator_id !== actor.administratorId
          ) {
            throw new CatalogApprovalError("already_approved");
          }
        } else {
          validateApproval(record, row);
          const used = await client.query("SELECT id FROM zuma.product_variants WHERE sku=$1", [
            row.variant.sku,
          ]);
          if (used.rows.length) {
            throw new CatalogApprovalError("already_approved");
          }
        }
        results.push({
          sourceId: row.sourceId,
          name: record.name,
          code: record.commercial_code,
          ...row.variant,
          stock: row.stock,
          publish: row.publish,
        });
      }
      return { rows: results, approvalEnabled: enabled };
    });
  }
  async approve(access: AdministrationAccess, value: unknown) {
    const actor = await requireFreshAdministrator(access),
      input = catalogApprovalBatchSchema.parse(value);
    const results: {
      sourceId: string;
      state: "approved" | "reused" | "rejected" | "uncertain" | "not_attempted";
      reason?: string;
    }[] = [];
    let stopped = false;
    for (const row of input.rows) {
      if (stopped) {
        results.push({ sourceId: row.sourceId, state: "not_attempted" });
        continue;
      }
      try {
        results.push({ sourceId: row.sourceId, state: await this.approveOne(actor, row) });
      } catch (error) {
        const controlled = error instanceof CatalogApprovalError;
        stopped = !controlled;
        results.push({
          sourceId: row.sourceId,
          state: controlled ? "rejected" : "uncertain",
          reason: controlled
            ? error.reason
            : "No se confirmó el resultado. Consulta el estado antes de reintentar",
        });
      }
    }
    return { rows: results };
  }
  private async approveOne(
    actor: AdministratorPrincipal,
    input: CatalogApproval,
  ): Promise<"approved" | "reused"> {
    return withTransaction(this.pool, async (client) => {
      if (!(await target(client))) {
        throw new CatalogApprovalError("unavailable");
      }
      await lockAdministrativeAuthorization(client, actor);
      const claim = await client.query(
        "SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AND pg_try_advisory_xact_lock(hashtextextended($2,0)) AS locked",
        [`catalog-approval:${input.operationId}`, `catalog-approval:source:${input.sourceId}`],
      );
      if (claim.rows[0]?.locked !== true) {
        throw new CatalogApprovalError("busy");
      }
      const operation = (
        await client.query(
          "SELECT source_id FROM zuma.catalog_commercial_approvals WHERE operation_id=$1",
          [input.operationId],
        )
      ).rows[0];
      if (operation && operation.source_id !== input.sourceId) {
        throw new CatalogApprovalError("identity");
      }
      const source = (
        await client.query(
          "SELECT product_id FROM zuma.catalog_source_items WHERE id=$1 AND state='imported'",
          [input.sourceId],
        )
      ).rows[0];
      if (!source) {
        throw new CatalogApprovalError("identity");
      }
      await client.query("SELECT id FROM zuma.products WHERE id=$1 FOR UPDATE", [
        source.product_id,
      ]);
      const record = (await readCatalogReviewRecords(client, true, input.sourceId))[0];
      if (!record) {
        throw new CatalogApprovalError("identity");
      }
      const requestHash = digest(input),
        prior = record.approval;
      if (prior) {
        if (
          prior.operation_id === input.operationId &&
          prior.request_sha256 === requestHash &&
          prior.administrator_id === actor.administratorId
        ) {
          return "reused";
        }
        throw new CatalogApprovalError("already_approved");
      }
      const row = validateApproval(record, input);
      // Solo transacciones SQL breves: nunca llamadas a Storage ni lectura de Excel aquí.
      if (input.activateTaxonomies) {
        await client.query("UPDATE zuma.brands SET is_active=true WHERE id=$1", [record.brand_id]);
        await client.query("UPDATE zuma.categories SET is_active=true WHERE id=$1", [
          record.category_id,
        ]);
        for (const [entity, entityId] of [
          ["brand", record.brand_id],
          ["category", record.category_id],
        ] as const) {
          await appendAdministratorAudit(client, actor.administratorId, {
            entity,
            entityId,
            operation: "activate",
            changedFields: ["isActive"],
          });
        }
      }
      const repository = new CatalogRepository(this.pool, client),
        variant = await repository.createVariant(record.product_id, input.variant);
      await client.query(
        "INSERT INTO zuma.inventory_balances(variant_id,physical,reserved,minimum) VALUES($1,$2,0,0)",
        [variant.id, input.stock],
      );
      await client.query(
        `INSERT INTO zuma.inventory_movements(id,operation_id,request_sha256,variant_id,order_id,kind,previous_physical,physical,previous_reserved,reserved,reason,administrator_id)
        VALUES($1,$2,$3,$4,NULL,'entry',0,$5,0,0,'Aprobación comercial inicial de catálogo importado',$6)`,
        [
          randomUUID(),
          input.operationId,
          requestHash,
          variant.id,
          input.stock,
          actor.administratorId,
        ],
      );
      await client.query(
        `INSERT INTO zuma.catalog_commercial_approvals(source_id,operation_id,request_sha256,source_revision,administrator_id,variant_id,approved_photo_sha256,decision)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
        [
          input.sourceId,
          input.operationId,
          requestHash,
          input.revision,
          actor.administratorId,
          variant.id,
          input.photoApproved ? (row.photo?.sha256 ?? null) : null,
          JSON.stringify(input),
        ],
      );
      if (input.publish) {
        await client.query(
          "UPDATE zuma.products SET status='published',primary_image_alt=CASE WHEN primary_image_url IS NULL THEN $3 ELSE primary_image_alt END,primary_image_url=coalesce(primary_image_url,$2) WHERE id=$1",
          [
            record.product_id,
            placeholderImage,
            "IMAGEN PROVISIONAL · No representa el artículo real",
          ],
        );
      }
      await appendAdministratorAudit(client, actor.administratorId, {
        entity: "variant",
        entityId: variant.id,
        operation: "create",
        changedFields: [
          "sku",
          "label",
          "acquisitionCostCents",
          "regularPriceCents",
          "availabilityMode",
        ],
      });
      await appendAdministratorAudit(client, actor.administratorId, {
        entity: "product",
        entityId: record.product_id,
        operation: input.publish ? "publish" : "update",
        changedFields: [
          "status",
          ...(input.publish && record.primary_image_url === null ? ["primaryImage" as const] : []),
        ],
      });
      return "approved";
    });
  }
}

/** Evita eludir la revisión creando variantes desde el formulario convencional. */
export async function assertImportedProductEditable(client: PoolClient, productId: string) {
  const installed = (
    await client.query(
      "SELECT to_regclass('zuma.catalog_source_items') AS sources,to_regclass('zuma.catalog_commercial_approvals') AS approvals",
    )
  ).rows[0];
  if (!installed?.sources) {
    return;
  }
  const source = (
    await client.query("SELECT id FROM zuma.catalog_source_items WHERE product_id=$1", [productId])
  ).rows[0];
  if (!source) {
    return;
  }
  if (
    !installed.approvals ||
    !(
      await client.query(
        "SELECT source_id FROM zuma.catalog_commercial_approvals WHERE source_id=$1",
        [source.id],
      )
    ).rows.length
  ) {
    throw new RepositoryError("publication_invalid");
  }
}
