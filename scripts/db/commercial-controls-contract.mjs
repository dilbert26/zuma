import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { commerceTables, mutableColumns, verifyCommerceStructure } from "./commerce-contract.mjs";
export const controlTables = {
  promotions:
    "id,version,name,kind,value,starts_at,ends_at,per_order_limit,unit_limit,units_consumed,is_active,updated_at",
  promotion_targets: "id,promotion_id,product_id,variant_id,is_active",
  promotion_allocations: "order_id,promotion_id,units,released_at,created_at",
  order_revisions:
    "id,order_id,operation_id,request_sha256,lines,delivery_method_id,payment_method_id,delivery_snapshot,payment_snapshot,subtotal_cents,delivery_cents,total_cents,reason,administrator_id,accepted_at,accepted_by,agreement,created_at",
  consent_events: "id,operation_id,order_id,granted,source,created_at",
  privacy_requests:
    "id,operation_id,order_id,kind,request,resolution,resolved_at,administrator_id,created_at",
};
export const controlsDefinitions = {
  ...commerceTables,
  shop_orders: commerceTables.shop_orders + ",current_revision_id",
  shop_order_lines: commerceTables.shop_order_lines + ",promotion_snapshot,discount_cents",
  ...controlTables,
};
export const controlsMutableColumns = {
  ...mutableColumns,
  shop_orders: mutableColumns.shop_orders + ",current_revision_id",
  promotions:
    "version,name,kind,value,starts_at,ends_at,per_order_limit,unit_limit,units_consumed,is_active,updated_at",
  promotion_targets: "is_active",
  promotion_allocations: "released_at",
  order_revisions: "accepted_at,accepted_by,agreement",
  privacy_requests: "resolution,resolved_at,administrator_id",
};
export function verifyControlsSource(source, marker) {
  const manifest = JSON.parse(marker);
  assert.equal(manifest.contractVersion, 6);
  assert.equal(
    createHash("sha256").update(source).digest("hex"),
    manifest.migrations["0006_commercial_controls.sql"],
  );
  assert.deepEqual(
    [...source.matchAll(/CREATE TABLE zuma\.([a-z_]+)\s*\(/g)].map((m) => m[1]),
    Object.keys(controlTables),
  );
  assert.equal((source.match(/^BEGIN;\r?$/gm) || []).length, 1);
  assert.equal((source.match(/^COMMIT;\r?$/gm) || []).length, 1);
  assert(!/^\s*(?:DROP|TRUNCATE|DELETE|INSERT|UPDATE)\b/im.test(source.replace(/^--.*$/gm, "")));
  return source.replace(/^BEGIN;\r?\n/m, "").replace(/^COMMIT;\s*$/m, "");
}
export async function verifyControlsStructure(
  query,
  definitions = controlsDefinitions,
  updates = controlsMutableColumns,
  foreignKeys = 29,
) {
  const result = await verifyCommerceStructure(query, definitions, updates, foreignKeys);
  const row = (
    await query(
      "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid='zuma.shop_order_lines'::regclass AND conname='shop_order_lines_pricing_check' AND convalidated",
    )
  ).rows[0];
  const definition = row?.definition?.replace(/[\s()]/g, "") ?? "";
  for (const requirement of [
    "discount_cents>=0",
    "discount_cents<quantity*unit_cents",
    "total_cents=quantity*unit_cents-discount_cents",
    "promotion_snapshotISNULLANDdiscount_cents=0",
    "promotion_snapshotISNOTNULLANDdiscount_cents>0",
  ]) {
    assert(definition.includes(requirement));
  }
  return result;
}
