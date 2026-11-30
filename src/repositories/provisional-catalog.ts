import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { withTransaction, RepositoryError, type CatalogPool } from "./database.ts";
import { readCatalogReviewRecords } from "./catalog-approval.ts";
import { provisionalPlan } from "../services/catalog/provisional-plan.ts";
import { digest } from "../services/catalog/import-manifest.ts";
import {
  PROVISIONAL_LABEL,
  PROVISIONAL_PURPOSE,
  PROVISIONAL_PLACEHOLDER_KEY,
  provisionalCatalogEnabled,
} from "../config/provisional-catalog.ts";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "../config/development-schema.ts";
import { variantInputSchema, imageReferenceSchema } from "../schemas/catalog.ts";

export type ProvisionalRow = ReturnType<typeof provisionalPlan>["rows"][number];
export class ProvisionalCatalogError extends RepositoryError {
  readonly reason: string;
  constructor(reason: string) {
    super("constraint_violation");
    if (!/^provisional_[a-z_]+$/.test(reason)) {
      throw new Error("provisional_reason_invalid");
    }
    this.message = reason;
    this.reason = reason;
  }
}
export function provisionalDecision(row: ProvisionalRow) {
  if (!row.eligible || !row.price.eligible) {
    throw new ProvisionalCatalogError("provisional_row_ineligible");
  }
  const variant = variantInputSchema.parse({
    sku: row.sku,
    label: row.label,
    regularPriceCents: row.price.cents,
    acquisitionCostCents: row.price.costCents,
    availabilityMode: "stock",
    isActive: true,
  });
  const value = {
    sourceId: row.sourceId,
    operationId: row.operationId,
    revision: row.revision,
    brand: row.brand,
    commercialCode: row.code,
    variant,
    stock: row.stock,
    identityConfirmed: true,
    photoApproved: !!row.photo,
    activateTaxonomies: true,
    publish: true,
    provisional: {
      purpose: PROVISIONAL_PURPOSE,
      label: PROVISIONAL_LABEL,
      projectRef: "emdbwbiybqbotwdtlula",
      commercialApproval: false,
      stockSimulated: true,
      costDerived: true,
      costRule: "50_percent_half_up_cent",
      priceRule: row.price.rule,
      priceEvidence: row.price.evidence,
      genericImage: !row.photo,
      sourceHash: row.sourceHash,
    },
  };
  if (Buffer.byteLength(JSON.stringify(value)) > 8192) {
    throw new ProvisionalCatalogError("provisional_metadata_too_large");
  }
  return value;
}
async function target(c: PoolClient) {
  const r = (
    await c.query(
      "SELECT current_database() AS database,current_user AS role,obj_description('zuma'::regnamespace,'pg_namespace')::jsonb AS marker,obj_description('zuma.catalog_commercial_approvals'::regclass,'pg_class') AS extension,s.ssl,s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()",
    )
  ).rows[0];
  if (
    !provisionalCatalogEnabled() ||
    r.database !== "postgres" ||
    r.role !== "zuma_app" ||
    digest(r.marker) !== digest(JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER)) ||
    r.extension !== "zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula" ||
    !r.ssl ||
    r.version !== "TLSv1.3"
  ) {
    throw new ProvisionalCatalogError("provisional_target_invalid");
  }
}
const packedSql = `jsonb_to_recordset($1::jsonb) AS x(source_id uuid,product_id uuid,variant_id uuid,operation_id uuid,sku text,label text,cost bigint,price bigint,stock integer,revision text,request_hash text,photo_sha text,decision jsonb,image_url text,image_alt text,generic boolean,brand_id uuid,category_id uuid)`;

/** Herramienta privada autorizada: no se expone como endpoint ni fabrica sesiones Better Auth. */
export class ProvisionalCatalogRepository {
  private readonly pool: CatalogPool;
  constructor(pool: CatalogPool) {
    this.pool = pool;
  }
  async seedBatch(actor: string, rows: ProvisionalRow[], placeholder: unknown) {
    z.string().min(1).max(128).parse(actor);
    z.array(z.uuid())
      .min(1)
      .max(25)
      .parse(rows.map((r) => r.sourceId));
    if (
      new Set(rows.map((r) => r.sourceId)).size !== rows.length ||
      new Set(rows.map((r) => r.productId)).size !== rows.length
    ) {
      throw new ProvisionalCatalogError("provisional_duplicate_input");
    }
    const image = imageReferenceSchema.parse(placeholder);
    if (
      image.url !==
        `https://emdbwbiybqbotwdtlula.supabase.co/storage/v1/object/public/zuma-product-images/${PROVISIONAL_PLACEHOLDER_KEY}` ||
      !image.alt.includes(PROVISIONAL_LABEL)
    ) {
      throw new ProvisionalCatalogError("provisional_placeholder_invalid");
    }
    const decisions = rows.map(provisionalDecision);
    return withTransaction(this.pool, async (c) => {
      await target(c);
      if (
        !(
          await c.query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked", [
            PROVISIONAL_PURPOSE,
          ])
        ).rows[0].locked
      ) {
        throw new ProvisionalCatalogError("provisional_batch_busy");
      }
      const identity = await c.query(
        "SELECT user_id FROM zuma.admin_identity WHERE user_id=$1 AND enabled AND singleton",
        [actor],
      );
      if (identity.rows.length !== 1) {
        throw new ProvisionalCatalogError("provisional_actor_invalid");
      }
      await c.query(
        "SELECT id FROM zuma.products WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [rows.map((r) => r.productId)],
      );
      const prior = (
        await c.query(
          "SELECT source_id,operation_id,variant_id,request_sha256,decision FROM zuma.catalog_commercial_approvals WHERE source_id=ANY($1::uuid[])",
          [rows.map((r) => r.sourceId)],
        )
      ).rows;
      const fresh: ProvisionalRow[] = [];
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i],
          old = prior.find((p) => p.source_id === row.sourceId);
        if (old) {
          if (
            old.operation_id !== row.operationId ||
            old.variant_id !== row.variantId ||
            old.request_sha256 !== digest(decisions[i]) ||
            old.decision.provisional?.purpose !== PROVISIONAL_PURPOSE
          ) {
            throw new ProvisionalCatalogError("provisional_operation_conflict");
          }
        } else {
          fresh.push(row);
        }
      }
      if (fresh.length) {
        const records = (await readCatalogReviewRecords(c, true)).filter((r) =>
          fresh.some((p) => p.sourceId === r.source_id),
        );
        const checked = provisionalPlan(records);
        if (
          checked.rows.length !== fresh.length ||
          fresh.some(
            (r) => digest(r) !== digest(checked.rows.find((p) => p.sourceId === r.sourceId)),
          )
        ) {
          throw new ProvisionalCatalogError("provisional_source_changed");
        }
        if (records.some((r) => r.status !== "draft" || r.variants.length || r.approval)) {
          throw new ProvisionalCatalogError("provisional_product_not_empty");
        }
        const packed = fresh.map((row) => {
          const decision = provisionalDecision(row);
          if (!row.price.eligible) {
            throw new ProvisionalCatalogError("provisional_price_invalid");
          }
          return {
            source_id: row.sourceId,
            product_id: row.productId,
            variant_id: row.variantId,
            operation_id: row.operationId,
            sku: row.sku,
            label: row.label,
            cost: row.price.costCents,
            price: row.price.cents,
            stock: row.stock,
            revision: row.revision,
            request_hash: digest(decision),
            photo_sha: row.photo?.sha256 ?? null,
            decision,
            image_url: image.url,
            image_alt: image.alt,
            generic: !row.photo,
            brand_id: row.brandId,
            category_id: row.categoryId,
          };
        });
        const json = JSON.stringify(packed);
        await c.query(
          `INSERT INTO zuma.product_variants(id,product_id,sku,label,acquisition_cost_cents,regular_price_cents,availability_mode,is_active) SELECT x.variant_id,x.product_id,x.sku,x.label,x.cost,x.price,'stock',true FROM ${packedSql}`,
          [json],
        );
        await c.query(
          `INSERT INTO zuma.inventory_balances(variant_id,physical,reserved,minimum) SELECT x.variant_id,x.stock,0,0 FROM ${packedSql}`,
          [json],
        );
        await c.query(
          `INSERT INTO zuma.inventory_movements(id,operation_id,request_sha256,variant_id,kind,previous_physical,physical,previous_reserved,reserved,reason,administrator_id) SELECT x.operation_id,x.operation_id,x.request_hash,x.variant_id,'entry',0,x.stock,0,0,$2,$3 FROM ${packedSql}`,
          [json, PROVISIONAL_LABEL + " · Existencias iniciales simuladas", actor],
        );
        await c.query(
          `INSERT INTO zuma.catalog_commercial_approvals(source_id,operation_id,request_sha256,source_revision,administrator_id,variant_id,approved_photo_sha256,decision) SELECT x.source_id,x.operation_id,x.request_hash,x.revision,$2,x.variant_id,x.photo_sha,x.decision FROM ${packedSql}`,
          [json, actor],
        );
        await c.query(
          `UPDATE zuma.products p SET status='published',primary_image_url=CASE WHEN x.generic THEN x.image_url ELSE p.primary_image_url END,primary_image_alt=CASE WHEN x.generic THEN x.image_alt ELSE p.primary_image_alt END FROM ${packedSql} WHERE p.id=x.product_id`,
          [json],
        );
        await c.query(
          `UPDATE zuma.brands SET is_active=true WHERE id IN(SELECT x.brand_id FROM ${packedSql}) AND NOT is_active`,
          [json],
        );
        await c.query(
          `UPDATE zuma.categories SET is_active=true WHERE id IN(SELECT x.category_id FROM ${packedSql}) AND NOT is_active`,
          [json],
        );
        const audits = packed.flatMap((r) => [
          {
            id: randomUUID(),
            entity: "variant",
            entity_id: r.variant_id,
            operation: "create",
            fields: ["sku", "regularPriceCents", "acquisitionCostCents"],
          },
          {
            id: randomUUID(),
            entity: "product",
            entity_id: r.product_id,
            operation: "publish",
            fields: ["status", "primaryImage"],
          },
        ]);
        await c.query(
          "INSERT INTO zuma.admin_audit_events(id,administrator_id,entity,entity_id,operation,changed_fields) SELECT x.id,$2,x.entity,x.entity_id,x.operation,x.fields FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,entity text,entity_id uuid,operation text,fields text[])",
          [JSON.stringify(audits), actor],
        );
        const counts = (
          await c.query(
            "SELECT count(*)::int AS count,sum(physical)::int AS stock FROM zuma.inventory_balances WHERE variant_id=ANY($1::uuid[])",
            [fresh.map((r) => r.variantId)],
          )
        ).rows[0];
        if (
          counts.count !== fresh.length ||
          counts.stock !== fresh.reduce((s, r) => s + r.stock, 0)
        ) {
          throw new ProvisionalCatalogError("provisional_batch_incomplete");
        }
      }
      await target(c);
      if (
        (
          await c.query(
            "SELECT user_id FROM zuma.admin_identity WHERE user_id=$1 AND enabled AND singleton",
            [actor],
          )
        ).rows.length !== 1
      ) {
        throw new ProvisionalCatalogError("provisional_actor_invalid");
      }
      return { created: fresh.length, reused: rows.length - fresh.length };
    });
  }
}
