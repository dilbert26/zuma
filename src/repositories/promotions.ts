import "server-only";
import { randomUUID, createHash } from "node:crypto";
import type { PoolClient } from "pg";
import { withClient, withTransaction, RepositoryError, type CatalogPool } from "./database.ts";
import { requireFreshAdministrator } from "../services/auth/authorization.ts";
import { lockAdministrativeAuthorization } from "./administration.ts";
import type { AdministrationAccess } from "../types/administration.ts";
import {
  promotionSchema,
  type PricingCampaign,
  type PromotionSnapshot,
} from "../schemas/promotions.ts";

const columns = `p.id,p.version,p.name,p.kind,p.value::text,p.starts_at AS "startsAt",p.ends_at AS "endsAt",p.per_order_limit AS "perOrderLimit",p.unit_limit AS "unitLimit",p.units_consumed AS "unitsConsumed",p.is_active AS "isActive",COALESCE((SELECT array_agg(t.product_id) FILTER(WHERE t.product_id IS NOT NULL) FROM zuma.promotion_targets t WHERE t.promotion_id=p.id AND t.is_active),'{}'::uuid[]) AS "productIds",COALESCE((SELECT array_agg(t.variant_id) FILTER(WHERE t.variant_id IS NOT NULL) FROM zuma.promotion_targets t WHERE t.promotion_id=p.id AND t.is_active),'{}'::uuid[]) AS "variantIds"`;

export async function loadCampaigns(
  c: PoolClient,
  variantIds: string[],
  locking: false | "share" | "update" = false,
) {
  const rows = (
    await c.query<PricingCampaign>(
      `SELECT ${columns} FROM zuma.promotions p WHERE p.is_active AND EXISTS(SELECT 1 FROM zuma.promotion_targets t WHERE t.promotion_id=p.id AND t.is_active AND (t.variant_id=ANY($1::uuid[]) OR t.product_id IN(SELECT product_id FROM zuma.product_variants WHERE id=ANY($1::uuid[])))) ORDER BY p.id${locking ? (locking === "update" ? " FOR UPDATE OF p" : " FOR SHARE OF p") : ""}`,
      [variantIds],
    )
  ).rows;
  if (rows.length > 500) {
    throw new RepositoryError("constraint_violation");
  }
  const now = (await c.query<{ now: Date }>("SELECT now() AS now")).rows[0].now;
  return { rows, now };
}
export async function consumePromotions(
  c: PoolClient,
  orderId: string,
  lines: { promotion?: PromotionSnapshot | null }[],
) {
  const units = new Map<string, number>();
  for (const line of lines) {
    if (line.promotion) {
      units.set(line.promotion.id, (units.get(line.promotion.id) ?? 0) + line.promotion.units);
    }
  }
  for (const [id, count] of [...units].sort(([a], [b]) => a.localeCompare(b))) {
    const result = await c.query(
      "UPDATE zuma.promotions SET units_consumed=units_consumed+$2 WHERE id=$1 AND is_active AND starts_at<=now() AND ends_at>now() AND units_consumed+$2<=unit_limit",
      [id, count],
    );
    if (result.rowCount !== 1) {
      throw new RepositoryError("constraint_violation");
    }
    await c.query(
      "INSERT INTO zuma.promotion_allocations(order_id,promotion_id,units) VALUES($1,$2,$3)",
      [orderId, id, count],
    );
  }
}
export async function releasePromotions(c: PoolClient, orderId: string) {
  const allocations = (
    await c.query(
      "SELECT promotion_id,units FROM zuma.promotion_allocations WHERE order_id=$1 AND released_at IS NULL ORDER BY promotion_id FOR UPDATE",
      [orderId],
    )
  ).rows;
  for (const a of allocations) {
    const changed = await c.query(
      "UPDATE zuma.promotions SET units_consumed=units_consumed-$2 WHERE id=$1 AND units_consumed>=$2",
      [a.promotion_id, a.units],
    );
    if (changed.rowCount !== 1) {
      throw new RepositoryError("constraint_violation");
    }
    await c.query(
      "UPDATE zuma.promotion_allocations SET released_at=now() WHERE order_id=$1 AND promotion_id=$2 AND released_at IS NULL",
      [orderId, a.promotion_id],
    );
  }
}

export class PromotionRepository {
  private readonly pool: CatalogPool;
  constructor(pool: CatalogPool) {
    this.pool = pool;
  }
  list() {
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query<PricingCampaign>(
            `SELECT ${columns} FROM zuma.promotions p ORDER BY p.updated_at DESC LIMIT 500`,
          )
        ).rows,
    );
  }
  async save(access: AdministrationAccess, value: unknown) {
    const v = promotionSchema.parse(value),
      digest = createHash("sha256").update(JSON.stringify(v)).digest("hex");
    const actor = await requireFreshAdministrator(access);
    return withTransaction(this.pool, async (c) => {
      await lockAdministrativeAuthorization(c, actor);
      await c.query("SELECT pg_advisory_xact_lock(928435,6)");
      const previous = (
        await c.query("SELECT request_sha256 FROM zuma.order_events WHERE operation_id=$1", [
          v.operationId,
        ])
      ).rows[0];
      if (previous) {
        if (previous.request_sha256 !== digest) {
          throw new RepositoryError("conflict");
        }
        return;
      }
      const current = (
        await c.query("SELECT version,units_consumed FROM zuma.promotions WHERE id=$1 FOR UPDATE", [
          v.id,
        ])
      ).rows[0];
      if (
        (current?.version ?? 0) !== v.expectedVersion ||
        (current?.units_consumed ?? 0) > v.unitLimit
      ) {
        throw new RepositoryError("conflict");
      }
      if (
        !current &&
        (await c.query("SELECT count(*)::int AS count FROM zuma.promotions")).rows[0].count >= 500
      ) {
        throw new RepositoryError("constraint_violation");
      }
      const productIds = v.targets.flatMap((t) => (t.productId ? [t.productId] : [])),
        variantIds = v.targets.flatMap((t) => (t.variantId ? [t.variantId] : []));
      if (
        (await c.query("SELECT id FROM zuma.products WHERE id=ANY($1::uuid[])", [productIds]))
          .rowCount !== productIds.length ||
        (
          await c.query("SELECT id FROM zuma.product_variants WHERE id=ANY($1::uuid[])", [
            variantIds,
          ])
        ).rowCount !== variantIds.length
      ) {
        throw new RepositoryError("invalid_reference");
      }
      const parameters = [
        v.id,
        v.name,
        v.kind,
        v.value,
        v.startsAt,
        v.endsAt,
        v.perOrderLimit,
        v.unitLimit,
        v.isActive,
      ];
      if (current) {
        await c.query(
          "UPDATE zuma.promotions SET version=version+1,name=$2,kind=$3,value=$4,starts_at=$5,ends_at=$6,per_order_limit=$7,unit_limit=$8,is_active=$9,updated_at=now() WHERE id=$1",
          parameters,
        );
      } else {
        await c.query(
          "INSERT INTO zuma.promotions(id,name,kind,value,starts_at,ends_at,per_order_limit,unit_limit,is_active) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)",
          parameters,
        );
      }
      await c.query("UPDATE zuma.promotion_targets SET is_active=false WHERE promotion_id=$1", [
        v.id,
      ]);
      for (const target of v.targets) {
        await c.query(
          "INSERT INTO zuma.promotion_targets(id,promotion_id,product_id,variant_id) VALUES($1,$2,$3,$4) ON CONFLICT(promotion_id,product_id,variant_id) DO UPDATE SET is_active=true",
          [randomUUID(), v.id, target.productId, target.variantId],
        );
      }
      await c.query(
        "INSERT INTO zuma.order_events(id,operation_id,request_sha256,kind,note,administrator_id) VALUES($1,$2,$3,'configuration','Promoción actualizada',$4)",
        [randomUUID(), v.operationId, digest, actor.administratorId],
      );
    });
  }
}
