import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { applyPromotions } from "../../src/services/pricing/promotions.ts";
import { promotionSchema } from "../../src/schemas/promotions.ts";
import {
  revisionSchema,
  customerRevisionSchema,
  privacyRequestSchema,
} from "../../src/schemas/order-revisions.ts";
import { DEVELOPMENT_CONTROLS_SCHEMA_MARKER } from "../../src/config/development-schema.ts";
import { verifyControlsSource } from "../../scripts/db/commercial-controls-contract.mjs";
import { CommerceRepository } from "../../src/repositories/commerce.ts";
import { PromotionRepository } from "../../src/repositories/promotions.ts";
const variant = randomUUID(),
  product = randomUUID(),
  now = new Date("2026-11-27T12:00:00Z"),
  products = new Map([[variant, product]]);
const line = { variantId: variant, unitCents: "10001", quantity: 1 };
const campaign = (changes = {}) => ({
  id: randomUUID(),
  version: 1,
  name: "Campaña sintética",
  kind: "percentage",
  value: "10",
  startsAt: new Date(+now - 1000),
  endsAt: new Date(+now + 1000),
  perOrderLimit: 3,
  unitLimit: 10,
  unitsConsumed: 0,
  isActive: true,
  productIds: [product],
  variantIds: [],
  ...changes,
});
test("Promociones: porcentaje exacto, redondeo por unidad y copia histórica", () => {
  const c = campaign(),
    result = applyPromotions([{ ...line, quantity: 3 }], products, [c], now)[0];
  assert.equal(result.unitCents, "10001");
  assert.equal(result.discountCents, "3000");
  assert.equal(result.totalCents, "27003");
  assert.equal(result.promotion.regularCents, "10001");
  assert.equal(result.promotion.units, 3);
  assert.equal(line.unitCents, "10001");
});
test("Promociones: aplica el mejor precio válido sin acumular", () => {
  const result = applyPromotions(
    [line],
    products,
    [campaign(), campaign({ kind: "special", value: "8000" })],
    now,
  )[0];
  assert.equal(result.unitCents, "10001");
  assert.equal(result.totalCents, "8000");
});
test("Promociones: compara el ahorro total elegible, no solo el menor precio de una unidad", () => {
  const result = applyPromotions(
    [{ ...line, quantity: 3 }],
    products,
    [campaign({ value: "20" }), campaign({ kind: "special", value: "5000", perOrderLimit: 1 })],
    now,
  )[0];
  assert.equal(result.totalCents, "24003");
  assert.equal(result.promotion.units, 3);
});
for (const [name, change] of Object.entries({
  desactivada: { isActive: false },
  futura: { startsAt: new Date(+now + 1) },
  terminada: { endsAt: now },
  agotada: { unitsConsumed: 10 },
  ajena: { productIds: [], variantIds: [randomUUID()] },
})) {
  test(`Promociones: rechaza campaña ${name}`, () => {
    assert.equal(applyPromotions([line], products, [campaign(change)], now)[0].promotion, null);
  });
}
test("Promociones: descuenta solo unidades elegibles por pedido o cupo y conserva el resto al precio normal", () => {
  for (const c of [campaign({ perOrderLimit: 1 }), campaign({ unitLimit: 2, unitsConsumed: 1 })]) {
    const result = applyPromotions([{ ...line, quantity: 2 }], products, [c], now)[0];
    assert.equal(result.totalCents, "19002");
    assert.equal(result.discountCents, "1000");
    assert.equal(result.promotion.units, 1);
  }
});
test("Promociones: el límite de campaña se comparte entre variantes del mismo pedido", () => {
  const other = randomUUID(),
    c = campaign({ perOrderLimit: 1 }),
    map = new Map([...products, [other, product]]);
  const first = applyPromotions([line, { ...line, variantId: other }], map, [c], now),
    second = applyPromotions([{ ...line, variantId: other }, line], map, [c], now);
  assert.deepEqual(first, second);
  assert.equal(first.filter((l) => l.promotion).length, 1);
});
test("Promociones: precio especial superior al regular no se utiliza", () => {
  assert.equal(
    applyPromotions([line], products, [campaign({ kind: "special", value: "10002" })], now)[0]
      .unitCents,
    "10001",
  );
});
test("Promociones: centavos grandes permanecen exactos y no permiten importes cero", () => {
  assert.equal(
    applyPromotions(
      [{ ...line, unitCents: "999999999999" }],
      products,
      [campaign({ value: "99" })],
      now,
    )[0].totalCents,
    "10000000000",
  );
  assert.throws(() => applyPromotions([{ ...line, unitCents: "0" }], products, [], now));
});
test("Campañas: validación estricta de fechas, destino, valores y duplicados", () => {
  const valid = {
    id: randomUUID(),
    operationId: randomUUID(),
    expectedVersion: 0,
    name: "Oferta sintética",
    kind: "percentage",
    value: "15",
    startsAt: new Date(+now - 1).toISOString(),
    endsAt: new Date(+now + 1).toISOString(),
    perOrderLimit: 2,
    unitLimit: 5,
    isActive: false,
    targets: [{ productId: product, variantId: null }],
  };
  assert.equal(promotionSchema.parse(valid).value, "15");
  for (const patch of [
    { value: "0" },
    { value: "100" },
    { endsAt: valid.startsAt },
    { targets: [] },
    { targets: [valid.targets[0], valid.targets[0]] },
    { targets: [{ productId: product, variantId: variant }] },
    { unitLimit: 0 },
    { secret: "prohibido" },
  ]) {
    assert.equal(promotionSchema.safeParse({ ...valid, ...patch }).success, false);
  }
});
test("Revisiones: no acepta precios del navegador ni líneas duplicadas", () => {
  const v = {
    operationId: randomUUID(),
    orderId: randomUUID(),
    deliveryId: randomUUID(),
    paymentId: randomUUID(),
    reason: "Cambio sintético",
    lines: [{ variantId: variant, quantity: 1 }],
  };
  assert.equal(revisionSchema.safeParse(v).success, true);
  assert.equal(revisionSchema.safeParse({ ...v, totalCents: "1" }).success, false);
  assert.equal(revisionSchema.safeParse({ ...v, lines: [...v.lines, ...v.lines] }).success, false);
  assert.equal(revisionSchema.safeParse({ ...v, lines: [] }).success, false);
});
test("Constancia: aceptar revisión y ejercer privacidad exige prueba privada y UUID exactos", () => {
  const v = { operationId: randomUUID(), receiptKey: "a".repeat(64), revisionId: randomUUID() };
  assert.equal(customerRevisionSchema.safeParse(v).success, true);
  assert.equal(customerRevisionSchema.safeParse({ ...v, receiptKey: "" }).success, false);
  assert.equal(
    privacyRequestSchema.safeParse({
      operationId: v.operationId,
      receiptKey: v.receiptKey,
      requestOperationId: randomUUID(),
      kind: "withdrawal",
      request: "Retirada sintética",
    }).success,
    true,
  );
});
test("Controles nuevos: contrato anterior bloquea antes de adquirir conexiones", async () => {
  let connections = 0;
  const pool = {
      connect() {
        connections++;
        throw new Error("No debe conectarse");
      },
    },
    repo = new CommerceRepository(pool);
  await assert.rejects(repo.reviseOrder({}, {}), { reason: "unavailable" });
  await assert.rejects(repo.requestPrivacy({}), { reason: "unavailable" });
  assert.equal(connections, 0);
  await assert.rejects(new PromotionRepository(pool).save({}, {}));
  assert.equal(connections, 0);
});
test("Contrato 6: huella revisada, seis tablas, historia inmutable y sin DML previo", async () => {
  const source = await readFile(
    new URL("../../src/db/migrations/0006_commercial_controls.sql", import.meta.url),
    "utf8",
  );
  assert.ok(verifyControlsSource(source, DEVELOPMENT_CONTROLS_SCHEMA_MARKER));
  assert.throws(() => verifyControlsSource(source + " ", DEVELOPMENT_CONTROLS_SCHEMA_MARKER));
  assert.ok(!/GRANT (?:ALL|DELETE|TRUNCATE)/i.test(source));
  assert.ok(
    !/GRANT UPDATE\([^)]*(?:lines|total_cents|request_sha256)[^)]*\) ON zuma.order_revisions/i.test(
      source,
    ),
  );
});
