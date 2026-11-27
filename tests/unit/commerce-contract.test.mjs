import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  commerceTables,
  mutableColumns,
  verifyCommerceSource,
} from "../../scripts/db/commerce-contract.mjs";
import { DEVELOPMENT_COMMERCE_SCHEMA_MARKER } from "../../src/config/development-schema.ts";
test("Contrato comercial: huella fijada y migración aditiva sin DML anterior", async () => {
  const source = await readFile(
    new URL("../../src/db/migrations/0005_commerce.sql", import.meta.url),
    "utf8",
  );
  const body = verifyCommerceSource(source, DEVELOPMENT_COMMERCE_SCHEMA_MARKER);
  assert(!/^BEGIN;/m.test(body));
  assert(!/^COMMIT;/m.test(body));
  assert.equal(Object.keys(commerceTables).length, 13);
  assert.throws(() => verifyCommerceSource(source + "\n", DEVELOPMENT_COMMERCE_SCHEMA_MARKER));
});
test("Contrato comercial: no permite reescribir identificadores, pruebas privadas o asientos históricos", () => {
  assert(!mutableColumns.shop_orders.includes("receipt_sha256"));
  assert(!mutableColumns.shop_orders.includes("operation_id"));
  for (const table of [
    "manual_payments",
    "order_events",
    "inventory_movements",
    "policy_versions",
    "shop_order_lines",
  ]) {
    assert.equal(mutableColumns[table], undefined);
  }
  for (const [table, columns] of Object.entries(mutableColumns)) {
    for (const column of columns.split(",")) {
      assert(commerceTables[table].split(",").includes(column));
    }
  }
});
