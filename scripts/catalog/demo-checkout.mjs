import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  configuration,
  verifyDestination,
  connectAdministrative,
  PROJECT,
} from "./development-target.mjs";
import { approvedMigrationSource, catalogState } from "./approval-contract.mjs";
import { ROOT } from "./prepare-inventory.mjs";
import { DEMO_PAYMENT, DEMO_DELIVERY } from "../../src/config/demo-checkout.ts";

/** Dos registros inactivos para las FK; no altera ajustes ni políticas comerciales. */
export async function prepareDemo(query) {
  await query("BEGIN");
  try {
    await query("SET LOCAL lock_timeout='2s'");
    await query("SELECT pg_advisory_xact_lock(hashtextextended('zuma-local-checkout-demo-v1',0))");
    for (const [table, resource] of [
      ["payment_methods", DEMO_PAYMENT],
      ["delivery_methods", DEMO_DELIVERY],
    ]) {
      const existing = (
        await query(
          `SELECT id,name,kind,instructions,is_active${table === "payment_methods" ? ",qr_url" : ",fee_cents::text AS fee_cents"} FROM zuma.${table} WHERE id=$1`,
          [resource.id],
        )
      ).rows[0];
      const expected = {
        id: resource.id,
        name: resource.name,
        kind: resource.kind,
        instructions: resource.instructions,
        is_active: false,
        ...(table === "payment_methods" ? { qr_url: null } : { fee_cents: "0" }),
      };
      if (existing) {
        assert.deepEqual(existing, expected, "demo_resource_conflict");
        continue;
      }
      await query(
        table === "payment_methods"
          ? "INSERT INTO zuma.payment_methods(id,name,kind,instructions,qr_url,is_active) VALUES($1,$2,$3,$4,NULL,false)"
          : "INSERT INTO zuma.delivery_methods(id,name,kind,instructions,fee_cents,is_active) VALUES($1,$2,$3,$4,0,false)",
        [resource.id, resource.name, resource.kind, resource.instructions],
      );
    }
    const done = await query("COMMIT");
    assert.equal(done.command, "COMMIT");
    return {
      code: 0,
      inactiveMethods: 2,
      commercialConfigurationChanged: false,
      policiesWritten: 0,
    };
  } catch (e) {
    await query("ROLLBACK").catch(() => {});
    throw e;
  }
}

/** Únicamente pedidos DEMO propios; se bloquea si existe cualquier efecto comercial. */
export async function cleanDemo(query, apply = false) {
  await query(apply ? "BEGIN" : "BEGIN READ ONLY");
  let committing = false;
  try {
    await query("SET LOCAL lock_timeout='2s'");
    const orders = (
      await query(
        `SELECT id,number,payment_method_id,delivery_method_id,current_revision_id FROM zuma.shop_orders WHERE number LIKE 'DEMO-%' ORDER BY id${apply ? " FOR UPDATE" : ""}`,
      )
    ).rows;
    for (const o of orders) {
      assert(
        o.payment_method_id === DEMO_PAYMENT.id &&
          o.delivery_method_id === DEMO_DELIVERY.id &&
          !o.current_revision_id,
        "demo_order_conflict",
      );
    }
    const ids = orders.map((o) => o.id);
    const effects = (
      await query(
        "SELECT (SELECT count(*)::int FROM zuma.inventory_movements WHERE order_id=ANY($1::uuid[])) AS stock,(SELECT count(*)::int FROM zuma.manual_payments WHERE order_id=ANY($1::uuid[])) AS payments,(SELECT count(*)::int FROM zuma.notification_outbox WHERE order_id=ANY($1::uuid[])) AS notifications,(SELECT count(*)::int FROM zuma.order_revisions WHERE order_id=ANY($1::uuid[])) AS revisions,(SELECT count(*)::int FROM zuma.shop_order_lines WHERE order_id=ANY($1::uuid[]) AND sku NOT LIKE 'ZUMA-TEST-%') AS foreign_lines",
        [ids],
      )
    ).rows[0];
    assert.deepEqual(effects, {
      stock: 0,
      payments: 0,
      notifications: 0,
      revisions: 0,
      foreign_lines: 0,
    });
    if (apply && ids.length) {
      await query("DELETE FROM zuma.consent_events WHERE order_id=ANY($1::uuid[])", [ids]);
      await query("DELETE FROM zuma.order_events WHERE order_id=ANY($1::uuid[])", [ids]);
      await query("DELETE FROM zuma.shop_order_lines WHERE order_id=ANY($1::uuid[])", [ids]);
      const deleted = await query(
        "DELETE FROM zuma.shop_orders WHERE id=ANY($1::uuid[]) AND number LIKE 'DEMO-%' AND payment_method_id=$2 AND delivery_method_id=$3",
        [ids, DEMO_PAYMENT.id, DEMO_DELIVERY.id],
      );
      assert.equal(deleted.rowCount, ids.length);
    }
    committing = apply;
    const done = await query(apply ? "COMMIT" : "ROLLBACK");
    assert.equal(done.command, apply ? "COMMIT" : "ROLLBACK");
    return {
      code: 0,
      demoOrders: orders.length,
      deleted: apply ? orders.length : 0,
      commercialEffects: effects,
    };
  } catch (e) {
    await query("ROLLBACK").catch(() => {});
    if (committing) {
      throw new Error("demo_commit_uncertain");
    }
    throw e;
  }
}

if (import.meta.main) {
  let c;
  try {
    assert(!process.env.VERCEL && !process.env.GIT_INDEX_FILE);
    const mode = process.argv[2] ?? "--inspect";
    assert(["--prepare", "--inspect", "--cleanup"].includes(mode));
    await approvedMigrationSource();
    if (mode === "--prepare") {
      c = await connectAdministrative();
      await c.query("BEGIN READ ONLY");
      const before = await catalogState(c);
      await c.query("ROLLBACK");
      await c.end();
      c = null;
      const directory = path.join(ROOT, "output/catalog-import", "local-demo");
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      await fs.writeFile(
        path.join(directory, `baseline-${randomUUID()}.json`),
        JSON.stringify({ projectRef: PROJECT, before }, null, 2) + "\n",
        { flag: "wx", mode: 0o600 },
      );
      c = new pg.Client(await configuration(false));
      c.on("error", () => {});
      await c.connect();
      await verifyDestination(c, "zuma_app");
      console.log(JSON.stringify(await prepareDemo(c.query.bind(c))));
    } else {
      c = await connectAdministrative();
      await verifyDestination(c, "postgres");
      console.log(JSON.stringify(await cleanDemo(c.query.bind(c), mode === "--cleanup")));
    }
  } catch {
    console.log(
      JSON.stringify({ code: 2, reason: "demo_operation_stopped", retryAutomatically: false }),
    );
    process.exitCode = 2;
  } finally {
    await c?.end().catch(() => {});
  }
}
