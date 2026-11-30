import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { connectAdministrative, verifyDestination, PROJECT } from "./development-target.mjs";
import { approvedMigrationSource } from "./approval-contract.mjs";
import { files, immutable } from "./provisional-development.mjs";
import { PROVISIONAL_PURPOSE } from "../../src/config/provisional-catalog.ts";
import { provisionalDecision } from "../../src/repositories/provisional-catalog.ts";
import { digest } from "../../src/services/catalog/import-manifest.ts";

/** Solo filas propias sin pedidos, promociones ni movimientos posteriores. Conserva la auditoría. */
export async function restoreProvisional(query, backup, plan, apply = false) {
  assert.equal(backup.projectRef, PROJECT);
  assert.equal(backup.purpose, PROVISIONAL_PURPOSE);
  let transaction = false,
    committing = false;
  try {
    await query(apply ? "BEGIN" : "BEGIN READ ONLY");
    transaction = true;
    await query("SET LOCAL lock_timeout = '2s'");
    await query("SET LOCAL statement_timeout = '15s'");
    const identity = (
      await query(
        "SELECT current_database() AS database,current_user AS role,obj_description('zuma'::regnamespace,'pg_namespace')::jsonb AS marker,s.ssl,s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()",
      )
    ).rows[0];
    assert(
      identity.database === "postgres" &&
        identity.role === "postgres" &&
        identity.marker.projectRef === PROJECT &&
        identity.marker.purpose === "zuma-development" &&
        identity.marker.contractVersion === 7 &&
        identity.ssl &&
        identity.version === "TLSv1.3",
    );
    assert.deepEqual(await immutable({ query }), backup.immutable, "recovery_documentary_changed");
    if (apply) {
      assert.equal(
        (
          await query("SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) AS locked", [
            PROVISIONAL_PURPOSE,
          ])
        ).rows[0].locked,
        true,
      );
    }
    const eligible = plan.rows.filter((r) => r.eligible);
    if (apply) {
      await query("SELECT id FROM zuma.products WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE", [
        eligible.map((r) => r.productId),
      ]);
    }
    const approvals = (
      await query(
        "SELECT source_id,variant_id,operation_id,request_sha256,decision FROM zuma.catalog_commercial_approvals WHERE source_id=ANY($1::uuid[])",
        [eligible.map((r) => r.sourceId)],
      )
    ).rows;
    for (const row of approvals) {
      const planned = eligible.find((r) => r.sourceId === row.source_id);
      assert(planned);
      assert.equal(row.request_sha256, digest(provisionalDecision(planned)));
      assert.equal(row.decision.provisional?.purpose, PROVISIONAL_PURPOSE);
    }
    const ids = approvals.map((r) => r.variant_id),
      productIds = eligible
        .filter((r) => approvals.some((a) => a.source_id === r.sourceId))
        .map((r) => r.productId);
    if (apply && ids.length) {
      await query(
        "SELECT id FROM zuma.product_variants WHERE id=ANY($1::uuid[]) ORDER BY id FOR UPDATE",
        [ids],
      );
    }
    const references = (
      await query(
        "SELECT (SELECT count(*)::int FROM zuma.shop_order_lines WHERE variant_id=ANY($1::uuid[])) AS orders,(SELECT count(*)::int FROM zuma.order_revisions r CROSS JOIN LATERAL jsonb_array_elements(r.lines) l WHERE l->>'variantId'=ANY($2::text[])) AS revisions,(SELECT count(*)::int FROM zuma.promotion_targets WHERE variant_id=ANY($1::uuid[]) OR product_id=ANY($3::uuid[])) AS promotions",
        [ids, ids, productIds],
      )
    ).rows[0];
    assert.deepEqual(
      references,
      { orders: 0, revisions: 0, promotions: 0 },
      "recovery_has_commercial_references",
    );
    const balances = (
      await query(
        "SELECT variant_id,physical,reserved FROM zuma.inventory_balances WHERE variant_id=ANY($1::uuid[])",
        [ids],
      )
    ).rows;
    const movements = (
      await query(
        "SELECT operation_id,variant_id,kind FROM zuma.inventory_movements WHERE variant_id=ANY($1::uuid[])",
        [ids],
      )
    ).rows;
    const variants = (
      await query(
        "SELECT id,product_id,sku,label,regular_price_cents::text AS price,acquisition_cost_cents::text AS cost,availability_mode,is_active FROM zuma.product_variants WHERE id=ANY($1::uuid[])",
        [ids],
      )
    ).rows;
    assert.equal(balances.length, ids.length);
    assert.equal(movements.length, ids.length);
    assert.equal(variants.length, ids.length);
    for (const row of approvals) {
      const initial = eligible.find((p) => p.sourceId === row.source_id),
        balance = balances.find((b) => b.variant_id === row.variant_id),
        movement = movements.find((m) => m.variant_id === row.variant_id),
        variant = variants.find((v) => v.id === row.variant_id);
      assert.deepEqual(
        variant,
        {
          id: initial.variantId,
          product_id: initial.productId,
          sku: initial.sku,
          label: initial.label,
          price: initial.price.cents,
          cost: initial.price.costCents,
          availability_mode: "stock",
          is_active: true,
        },
        "recovery_variant_changed",
      );
      assert.equal(balance.physical, initial.stock);
      assert.equal(balance.reserved, 0);
      assert.equal(movement.operation_id, row.operation_id);
      assert.equal(movement.kind, "entry");
    }
    const products = (
      await query("SELECT to_jsonb(p) AS row FROM zuma.products p WHERE id=ANY($1::uuid[])", [
        productIds,
      ])
    ).rows.map((r) => r.row);
    for (const current of products) {
      const old = backup.products.find((p) => p.id === current.id),
        planned = eligible.find((p) => p.productId === current.id);
      assert(old && planned);
      assert.equal(current.status, "published");
      assert.equal(current.primary_image_url, planned.photo?.url ?? plan.placeholderUrl);
      for (const key of Object.keys(old)) {
        if (!["status", "primary_image_url", "primary_image_alt", "updated_at"].includes(key)) {
          assert.deepEqual(current[key], old[key], "recovery_product_changed");
        }
      }
    }
    // Las taxonomías compartidas se conservan activas: no se desactivan otros artículos.
    if (apply && ids.length) {
      await query(
        "DELETE FROM zuma.catalog_commercial_approvals WHERE source_id=ANY($1::uuid[]) AND decision->'provisional'->>'purpose'=$2",
        [approvals.map((r) => r.source_id), PROVISIONAL_PURPOSE],
      );
      await query(
        "DELETE FROM zuma.inventory_movements WHERE variant_id=ANY($1::uuid[]) AND operation_id=ANY($2::uuid[])",
        [ids, approvals.map((r) => r.operation_id)],
      );
      await query("DELETE FROM zuma.inventory_balances WHERE variant_id=ANY($1::uuid[])", [ids]);
      await query(
        "DELETE FROM zuma.product_variants WHERE id=ANY($1::uuid[]) AND sku LIKE 'ZUMA-TEST-%'",
        [ids],
      );
      await query(
        "UPDATE zuma.products p SET status=x.status,primary_image_url=x.primary_image_url,primary_image_alt=x.primary_image_alt FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,status text,primary_image_url text,primary_image_alt text) WHERE p.id=x.id",
        [JSON.stringify(backup.products.filter((p) => productIds.includes(p.id)))],
      );
      const events = productIds.map((id) => ({ id: randomUUID(), entity_id: id }));
      await query(
        "INSERT INTO zuma.admin_audit_events(id,administrator_id,entity,entity_id,operation,changed_fields) SELECT x.id,$2,'product',x.entity_id,'update',ARRAY['status','primaryImage'] FROM jsonb_to_recordset($1::jsonb) AS x(id uuid,entity_id uuid)",
        [JSON.stringify(events), backup.actor[0].user_id],
      );
    }
    committing = apply;
    const done = await query(apply ? "COMMIT" : "ROLLBACK");
    assert.equal(done.command, apply ? "COMMIT" : "ROLLBACK");
    transaction = false;
    return {
      code: 0,
      applied: apply,
      restorable: ids.length,
      existingAuditPreserved: true,
      taxonomiesKeptActive: true,
      placeholderRemovalPending: apply,
    };
  } catch (e) {
    if (transaction) {
      await query("ROLLBACK").catch(() => {});
    }
    if (committing) {
      throw new Error("recovery_commit_requires_independent_inspection");
    }
    throw e;
  }
}
if (import.meta.main) {
  let c;
  try {
    const args = process.argv.slice(2);
    assert(args.length === 0 || (args.length === 2 && args[0] === "--apply-backup"));
    await approvedMigrationSource();
    const { manifest, value, backup } = await files();
    if (args.length) {
      assert.equal(args[1], manifest.backupSha256);
    }
    c = await connectAdministrative();
    await verifyDestination(c, "postgres");
    const plan = {
      ...value,
      placeholderUrl: `https://${PROJECT}.supabase.co/storage/v1/object/public/zuma-product-images/${manifest.placeholder.key}`,
    };
    const result = await restoreProvisional(c.query.bind(c), backup, plan, args.length > 0);
    console.log(JSON.stringify(result));
  } catch {
    console.log(
      JSON.stringify({
        code: 2,
        reason: "provisional_recovery_stopped",
        retryAutomatically: false,
      }),
    );
    process.exitCode = 2;
  } finally {
    await c?.end().catch(() => {});
  }
}
