import test from "node:test";
import assert from "node:assert/strict";
import {
  sellerProfileSchema,
  emptySellerProfile,
  shippingQuotationSchema,
  BOLIVIA_DEPARTMENTS,
} from "../../src/schemas/bolivia.ts";
import {
  sellerRequirements,
  commercialStage,
  paymentAllowed,
  shippingAccepted,
} from "../../src/services/commerce/bolivia.ts";
import {
  receiptResponseSchema,
  paymentMethodSchema,
  paymentDescriptionSchema,
} from "../../src/schemas/commerce.ts";
import { readFile } from "node:fs/promises";

test("Lanzamiento: ficha vacía es guardable pero nunca acredita preparación comercial", () => {
  assert.equal(sellerProfileSchema.safeParse(emptySellerProfile).success, true);
  assert.ok(sellerRequirements(emptySellerProfile).length >= 8);
  assert.ok(sellerRequirements({ ...emptySellerProfile, country: "PE" }).length);
  assert.equal(
    sellerProfileSchema.safeParse({ ...emptySellerProfile, secret: "not-accepted" }).success,
    false,
  );
});
test("Envío: cotización exacta, plazo obligatorio y departamentos exclusivamente bolivianos", () => {
  assert.deepEqual(shippingQuotationSchema.parse({ feeCents: "0", leadTime: "Plazo sintético" }), {
    feeCents: "0",
    leadTime: "Plazo sintético",
  });
  for (const feeCents of ["", "-1", "1.50", "0001"]) {
    assert.equal(
      shippingQuotationSchema.safeParse({ feeCents, leadTime: "Ensayo" }).success,
      false,
    );
  }
  assert.equal(shippingQuotationSchema.safeParse({ feeCents: "100", leadTime: "" }).success, false);
  assert.equal(BOLIVIA_DEPARTMENTS.length, 9);
});
test("Pedido: aceptación y confirmación administrativa son condiciones independientes de pago", () => {
  const order = {
    status: "pending",
    paidCents: "0",
    totalCents: "1000",
    delivery: { quoteRequired: true },
  };
  assert.equal(shippingAccepted(order), false);
  assert.equal(paymentAllowed(order), false);
  order.delivery = { quoteRequired: false, leadTime: "Plazo sintético" };
  order.revision = { acceptedAt: new Date() };
  assert.equal(shippingAccepted(order), true);
  assert.equal(paymentAllowed(order), false);
  order.status = "confirmed";
  assert.equal(paymentAllowed(order), true);
  order.status = "cancelled";
  assert.equal(paymentAllowed(order), false);
});
test("Estados: un comprobante en revisión no acredita dinero ni preparación", () => {
  const o = { status: "pending", paidCents: "0", totalCents: "1000", delivery: {} };
  assert.match(commercialStage(o), /importe pendiente/);
  o.revision = { acceptedAt: null };
  assert.match(commercialStage(o), /aceptación/);
  o.status = "confirmed";
  assert.equal(commercialStage(o), "Pendiente de pago");
  o.fulfillment = "payment_review";
  assert.equal(commercialStage(o), "Pago en revisión");
  o.paidCents = "1000";
  assert.equal(commercialStage(o), "Pago confirmado");
  o.fulfillment = "preparing";
  assert.equal(commercialStage(o), "En preparación");
  o.status = "dispatched";
  assert.equal(commercialStage(o), "Enviado");
  o.fulfillment = "delivered";
  assert.equal(commercialStage(o), "Entregado");
  o.status = "cancelled";
  assert.equal(commercialStage(o), "Cancelado");
});
test("Pago: redacción pública del QR no debilita la validación de configuración", () => {
  const v = {
    id: "10000000-0000-4000-8000-000000000001",
    name: "Ensayo",
    kind: "qr",
    instructions: "Pendiente",
    qrUrl: null,
    isActive: true,
  };
  assert.equal(paymentMethodSchema.safeParse(v).success, false);
  assert.equal(paymentDescriptionSchema.safeParse(v).success, true);
  assert.equal(
    receiptResponseSchema.shape.payment.safeParse({ ...v, secret: "blocked" }).success,
    false,
  );
});
test("0011: aditiva, sin escrituras comerciales ni permisos de borrado; destino cerrado", async () => {
  const sql = await readFile(
    new URL("../../src/db/migrations/0011_bolivia_launch.sql", import.meta.url),
    "utf8",
  );
  assert.match(sql, /^BEGIN;/m);
  assert.match(sql, /COMMIT;\s*$/);
  assert.match(sql, /pg_advisory_xact_lock/);
  assert.match(sql, /emdbwbiybqbotwdtlula/);
  assert.equal((sql.match(/CREATE TABLE/g) || []).length, 2);
  assert.doesNotMatch(sql, /\b(?:DELETE|TRUNCATE|DROP|UPDATE|ALTER)\s+(?:TABLE\s+)?zuma\./i);
  assert.doesNotMatch(sql, /GRANT\s+(?:ALL|DELETE|TRUNCATE|CREATE)/i);
  assert.match(sql, /UNIQUE/);
  assert.match(sql, /created_at timestamptz NOT NULL DEFAULT clock_timestamp\(\)/);
  assert.match(sql, /ON DELETE RESTRICT/);
});
