import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { CommerceRepository } from "../../src/repositories/commerce.ts";
import {
  checkoutSchema,
  cartSchema,
  shopProductSchema,
  shopConfigurationSchema,
} from "../../src/schemas/commerce.ts";
import { changeCart, readCart, writeCart, readReceipt, CART_DAYS } from "../../src/lib/cart.ts";
import { rateSubject } from "../../src/services/commerce/http.ts";
import { emptySellerProfile } from "../../src/schemas/bolivia.ts";
const priorLive = process.env.ZUMA_LIVE_SALES_ENABLED;
process.env.ZUMA_LIVE_SALES_ENABLED = "true";
test.after(() => {
  if (priorLive === undefined) {
    delete process.env.ZUMA_LIVE_SALES_ENABLED;
  } else {
    process.env.ZUMA_LIVE_SALES_ENABLED = priorLive;
  }
});

const variantId = "10000000-0000-4000-8000-000000000001",
  deliveryId = "20000000-0000-4000-8000-000000000001",
  paymentId = "30000000-0000-4000-8000-000000000001";
function access() {
  const now = new Date();
  return {
    now: () => now,
    readSession: async () => ({
      user: { id: "synthetic-admin" },
      session: {
        id: "synthetic-session",
        userId: "synthetic-admin",
        createdAt: new Date(+now - 1000),
        expiresAt: new Date(+now + 60000),
      },
    }),
    readBinding: async () => ({ userId: "synthetic-admin", enabled: true }),
  };
}

// Simulación de persistencia. Los ensayos reales de concurrencia se ejecutan por separado.
function fixture() {
  let state = {
      orders: [],
      lines: [],
      events: [],
      payments: [],
      revisions: [],
      fulfillment: [],
      movements: [],
      balance: { physical: 1, reserved: 0, minimum: 0 },
    },
    snapshot,
    tail = Promise.resolve();
  const calls = [];
  const flags = {
    authorized: true,
    checkout: true,
    price: "10000",
    auditFails: false,
    launchReady: true,
    sellerComplete: true,
  };
  const configuration = {
    name: "Zuma",
    whatsapp: "59170000000",
    contactEmail: "synthetic@example.invalid",
    city: "Entorno sintético",
    checkoutEnabled: true,
    announcement: "",
    heroTitle: "Colección",
    heroText: "",
  };
  const delivery = {
    id: deliveryId,
    name: "Entrega de ensayo",
    kind: "delivery",
    instructions: "Solo datos sintéticos",
    feeCents: "1000",
    isActive: true,
  };
  const payment = {
    id: paymentId,
    name: "Pago de ensayo",
    kind: "transfer",
    instructions: "No realizar cobros",
    qrUrl: null,
    isActive: true,
  };
  const policies = ["privacidad", "condiciones", "entregas", "cancelaciones", "devoluciones"].map(
    (slug) => ({ id: randomUUID(), versionId: randomUUID(), version: 1, slug }),
  );
  const rows = (value = []) => ({ rows: structuredClone(value), rowCount: value.length });
  const client = {
    async query(sql, v = []) {
      calls.push({ sql, values: v });
      if (sql.startsWith("SELECT to_regclass")) {
        return rows([{ ready: flags.launchReady }]);
      }
      if (sql.includes("FROM zuma.seller_profile")) {
        return rows([
          {
            profile: flags.sellerComplete
              ? {
                  ...emptySellerProfile,
                  legalName: "Vendedor sintético",
                  address: "Domicilio sintético",
                  billingInstructions: "Procedimiento sintético",
                  serviceHours: "Horario sintético",
                  complaintsEmail: "synthetic@example.invalid",
                  consumerReview: "Revisión sintética",
                  taxReview: "Revisión sintética",
                  cosmeticsReview: "Revisión sintética",
                  policiesApproved: true,
                }
              : emptySellerProfile,
          },
        ]);
      }
      if (sql.startsWith("SELECT EXISTS(SELECT 1 FROM zuma.products")) {
        return rows([{ ready: true }]);
      }
      if (
        sql.startsWith("SELECT request_sha256,administrator_id FROM zuma.order_fulfillment_events")
      ) {
        return rows(
          state.fulfillment
            .filter((r) => r.operationId === v[0])
            .map((r) => ({ request_sha256: r.digest, administrator_id: r.actor })),
        );
      }
      if (sql.includes("FROM zuma.order_fulfillment_events")) {
        return rows(state.fulfillment.filter((r) => r.orderId === v[0]));
      }
      if (sql.startsWith("INSERT INTO zuma.order_fulfillment_events")) {
        state.fulfillment.push({
          id: v[0],
          operationId: v[1],
          orderId: v[2],
          actor: v[3],
          kind: v[4],
          note: v[5],
          digest: v[6],
          createdAt: new Date(),
        });
        return rows();
      }
      if (sql.includes("FROM zuma.promotions p")) {
        return rows();
      }
      if (sql === "SELECT now() AS now") {
        return rows([{ now: new Date() }]);
      }
      if (sql.startsWith("SELECT id,product_id FROM zuma.product_variants")) {
        return rows([{ id: variantId, product_id: randomUUID() }]);
      }
      if (sql.startsWith("INSERT INTO zuma.consent_events")) {
        return rows();
      }
      if (sql.startsWith("SELECT r.id,r.lines")) {
        return rows(
          state.revisions.filter(
            (r) =>
              r.order_id === v[0] && state.orders.find((o) => o.id === v[0])?.revisionId === r.id,
          ),
        );
      }
      if (sql.startsWith("SELECT id,order_id,request_sha256 FROM zuma.order_revisions")) {
        return rows(state.revisions.filter((r) => r.operation_id === v[0]));
      }
      if (sql.startsWith("INSERT INTO zuma.order_revisions")) {
        state.revisions.push({
          id: v[0],
          order_id: v[1],
          operation_id: v[2],
          request_sha256: v[3],
          lines: JSON.parse(v[4]),
          deliveryId: v[5],
          paymentId: v[6],
          delivery: JSON.parse(v[7]),
          payment: JSON.parse(v[8]),
          deliveryCents: v[10],
          totalCents: v[11],
          acceptedAt: null,
          agreement: "",
        });
        return rows();
      }
      if (sql.startsWith("UPDATE zuma.shop_orders SET current_revision_id")) {
        state.orders.find((o) => o.id === v[0]).revisionId = v[1];
        return rows();
      }
      if (sql.startsWith("UPDATE zuma.order_revisions SET accepted_at")) {
        Object.assign(
          state.revisions.find((r) => r.id === v[0]),
          { acceptedAt: new Date(), agreement: v[1] },
        );
        return rows();
      }
      if (sql.startsWith("SELECT request_sha256 FROM zuma.order_events")) {
        return rows(state.events.filter((e) => e.operation_id === v[0]));
      }
      if (sql.startsWith("SELECT id FROM zuma.manual_payments WHERE reference")) {
        return rows(state.payments.filter((p) => p.reference === v[0]));
      }
      if (sql.includes("FROM zuma.promotion_allocations")) {
        return rows();
      }
      if (sql === "BEGIN") {
        snapshot = structuredClone(state);
        return { rows: [], command: "BEGIN" };
      }
      if (sql === "ROLLBACK") {
        state = snapshot;
        return { rows: [], command: "ROLLBACK" };
      }
      if (sql === "COMMIT") {
        return { rows: [], command: "COMMIT" };
      }
      if (
        sql.startsWith("SET LOCAL") ||
        sql.startsWith("SELECT pg_advisory_xact_lock") ||
        (sql.startsWith("SELECT id FROM zuma.shop_orders") && sql.includes("FOR UPDATE"))
      ) {
        return rows();
      }
      if (sql.includes("FOR SHARE OF s")) {
        return rows(flags.authorized ? [{ allowed: true }] : []);
      }
      if (sql.includes("FROM zuma.shop_configuration WHERE singleton")) {
        return rows([{ ...configuration, checkoutEnabled: flags.checkout }]);
      }
      if (sql.includes("FROM zuma.delivery_methods WHERE id=$1")) {
        return rows(v[0] === deliveryId ? [delivery] : []);
      }
      if (sql.includes("FROM zuma.payment_methods WHERE id=$1")) {
        return rows(v[0] === paymentId ? [payment] : []);
      }
      if (sql.startsWith("SELECT d.id,d.slug")) {
        return rows(policies);
      }
      if (sql === "SELECT id FROM zuma.policy_documents ORDER BY id FOR SHARE") {
        return rows(policies.map((p) => ({ id: p.id })));
      }
      if (sql.startsWith("SELECT v.id,p.name")) {
        return rows(
          v[0].includes(variantId)
            ? [
                {
                  id: variantId,
                  name: "Producto sintético",
                  label: "Presentación de ensayo",
                  sku: "SYN-1",
                  price: flags.price,
                  mode: "stock",
                  available: state.balance.physical - state.balance.reserved,
                },
              ]
            : [],
        );
      }
      if (sql.startsWith("SELECT id,request_sha256")) {
        return rows(
          state.orders
            .filter((o) => o.operationId === v[0])
            .map((o) => ({ id: o.id, digest: o.digest })),
        );
      }
      if (sql.startsWith("INSERT INTO zuma.shop_orders")) {
        state.orders.push({
          id: v[0],
          number: v[1],
          operationId: v[2],
          digest: v[3],
          receiptDigest: v[4],
          name: v[5],
          phone: v[6],
          email: v[7],
          address: v[8],
          city: v[9],
          notes: v[10],
          deliveryId: v[11],
          paymentId: v[12],
          delivery: JSON.parse(v[13]),
          payment: JSON.parse(v[14]),
          totalCents: v[17],
          deliveryCents: v[16],
          status: "pending",
          createdAt: new Date(),
          reviewedAt: null,
        });
        return rows();
      }
      if (sql.startsWith("INSERT INTO zuma.shop_order_lines")) {
        state.lines.push({
          orderId: v[1],
          variantId: v[2],
          productName: v[3],
          label: v[4],
          sku: v[5],
          availabilityMode: v[6],
          quantity: v[7],
          unitCents: v[8],
          totalCents: v[9],
        });
        return rows();
      }
      if (sql.includes("FROM zuma.shop_orders WHERE id=$1 AND receipt_sha256")) {
        return rows(
          state.orders
            .filter((o) => o.id === v[0] && o.receiptDigest === v[1])
            .map((o) => ({
              id: o.id,
              number: o.number,
              status: o.status,
              totalCents: o.totalCents,
              deliveryCents: o.deliveryCents,
              createdAt: o.createdAt,
              delivery: o.delivery,
              payment: o.payment,
            })),
        );
      }
      if (sql.startsWith("SELECT id FROM zuma.shop_orders WHERE operation_id")) {
        return rows(
          state.orders
            .filter((o) => o.operationId === v[0] && o.receiptDigest === v[1])
            .map((o) => ({ id: o.id })),
        );
      }
      if (
        sql.startsWith('SELECT variant_id AS "variantId",product_name AS') &&
        sql.endsWith("ORDER BY id")
      ) {
        return rows(
          state.lines
            .filter((l) => l.orderId === v[0])
            .map(({ variantId, productName, label, quantity, unitCents, totalCents }) => ({
              variantId,
              productName,
              label,
              quantity,
              unitCents,
              totalCents,
            })),
        );
      }
      if (sql.startsWith("SELECT id,number,customer_name")) {
        return rows(state.orders.filter((o) => o.id === v[0]));
      }
      if (sql.startsWith("SELECT variant_id AS")) {
        return rows(state.lines.filter((l) => l.orderId === v[0]));
      }
      if (sql.startsWith("INSERT INTO zuma.notification_outbox")) {
        return rows();
      }
      if (sql.startsWith("INSERT INTO zuma.order_events")) {
        if (flags.auditFails) {
          throw new Error("Auditoría sintética fallida");
        }
        state.events.push({
          order_id: v[1],
          operation_id: v[2],
          kind: sql.includes("'created'")
            ? "created"
            : sql.includes("'payment'")
              ? "payment"
              : v[3],
          note: sql.includes("'payment'") ? "Pago manual verificado" : (v[4] ?? ""),
          createdAt: new Date(),
        });
        return rows();
      }
      if (sql.startsWith("SELECT order_id,kind,note")) {
        return rows(state.events.filter((e) => e.operation_id === v[0]));
      }
      if (sql.startsWith("SELECT kind,note,created_at")) {
        return rows(state.events.filter((e) => e.order_id === v[0]));
      }
      if (sql.startsWith("SELECT id,amount_cents")) {
        return rows(
          state.payments
            .filter((p) => p.order_id === v[0])
            .map((p) => ({
              id: p.id,
              amountCents: p.amount,
              reference: p.reference,
              createdAt: p.createdAt,
            })),
        );
      }
      if (sql.startsWith("SELECT order_id,method_id")) {
        return rows(state.payments.filter((p) => p.operation_id === v[0]));
      }
      if (sql.startsWith("INSERT INTO zuma.manual_payments")) {
        state.payments.push({
          id: v[0],
          operation_id: v[1],
          order_id: v[2],
          method_id: v[3],
          amount: v[4],
          reference: v[5],
          createdAt: new Date(),
        });
        return rows();
      }
      if (sql.startsWith("INSERT INTO zuma.inventory_balances")) {
        return rows();
      }
      if (sql.startsWith("SELECT physical,reserved")) {
        return rows([state.balance]);
      }
      if (sql.startsWith("UPDATE zuma.inventory_balances")) {
        state.balance = { physical: v[1], reserved: v[2], minimum: v[3] };
        return rows();
      }
      if (sql.startsWith("INSERT INTO zuma.inventory_movements")) {
        state.movements.push({ digest: v[2], variant_id: v[3], operation_id: v[1], kind: v[5] });
        return rows();
      }
      if (sql.startsWith("SELECT request_sha256 AS digest")) {
        return rows(state.movements.filter((m) => m.operation_id === v[0]));
      }
      if (sql.startsWith("UPDATE zuma.shop_orders SET status")) {
        state.orders.find((o) => o.id === v[0]).status = v[1];
        return rows();
      }
      if (sql.startsWith("UPDATE zuma.shop_orders SET reviewed_at")) {
        state.orders.find((o) => o.id === v[0]).reviewedAt = new Date();
        return rows();
      }
      throw new Error("Sentencia no prevista en simulación");
    },
  };
  const pool = {
    async connect() {
      const prior = tail;
      let release;
      tail = new Promise((r) => {
        release = r;
      });
      await prior;
      return { ...client, release };
    },
  };
  const repo = new CommerceRepository(pool, true);
  return { repo, flags, calls, state: () => state, delivery, payment };
}
async function input(f) {
  const lines = [{ variantId, quantity: 1 }],
    quote = await f.repo.quote({ lines, deliveryId, paymentId });
  return checkoutSchema.parse({
    lines,
    deliveryId,
    paymentId,
    quoteSha256: quote.sha256,
    operationId: randomUUID(),
    receiptKey: randomBytes(32).toString("hex"),
    customer: {
      name: "Clienta sintética",
      phone: "+12025550123",
      email: "buyer@example.invalid",
      address: "Dirección exclusivamente ficticia",
      city: "Ciudad de ensayo",
      notes: "",
    },
    acceptPolicies: true,
    promotionalConsent: false,
    country: "BO",
    department: "Santa Cruz",
  });
}
async function acceptShipping(f, id) {
  const r = await f.repo.reviseOrder(access(), {
    operationId: randomUUID(),
    orderId: id,
    lines: [{ variantId, quantity: 1 }],
    deliveryId,
    paymentId,
    reason: "Cotización sintética",
    shipping: { feeCents: "1000", leadTime: "Plazo sintético" },
  });
  await f.repo.acceptRevision(access(), {
    operationId: randomUUID(),
    orderId: id,
    revisionId: r.id,
    agreement: "Aceptación sintética expresa",
  });
}

test("Comercio: registro idempotente conserva precios históricos sin reservar stock", async () => {
  const f = fixture(),
    request = await input(f);
  const first = await f.repo.checkout(request),
    second = await f.repo.checkout(request);
  assert.equal(first.id, second.id);
  assert.equal(first.totalCents, "10000");
  assert.equal(first.delivery.quoteRequired, true);
  assert.equal(f.state().orders.length, 1);
  assert.equal(f.state().balance.reserved, 0);
  assert.equal(first.status, "pending");
  assert.ok(!JSON.stringify(first).includes("acquisition"));
  assert.ok(!JSON.stringify(first).includes("receiptDigest"));
});
test("Comercio: misma operación con otros datos bloquea y no duplica", async () => {
  const f = fixture(),
    request = await input(f);
  await f.repo.checkout(request);
  await assert.rejects(
    f.repo.checkout({ ...request, customer: { ...request.customer, name: "Otros datos" } }),
    { reason: "conflict" },
  );
  assert.equal(f.state().orders.length, 1);
});
test("Comercio: no acepta precios del cliente ni campos adicionales", async () => {
  const f = fixture(),
    request = await input(f);
  assert.equal(checkoutSchema.safeParse({ ...request, totalCents: "1" }).success, false);
  f.flags.price = "12000";
  await assert.rejects(f.repo.checkout(request), { reason: "changed" });
  assert.equal(f.state().orders.length, 0);
});
test("Comercio: solicitud recuperable tras perder respuesta, con prueba privada", async () => {
  const f = fixture(),
    request = await input(f),
    saved = await f.repo.checkout(request);
  assert.equal((await f.repo.receipt(request.operationId, request.receiptKey)).id, saved.id);
  await assert.rejects(f.repo.receipt(request.operationId, randomBytes(32).toString("hex")), {
    reason: "missing",
  });
});
test("Comercio: confirmar reserva; despachar descuenta una sola vez", async () => {
  const f = fixture(),
    order = await f.repo.checkout(await input(f));
  await acceptShipping(f, order.id);
  const action = {
    operationId: randomUUID(),
    orderId: order.id,
    action: "confirm",
    note: "Acuerdo sintético aceptado",
  };
  await f.repo.orderAction(access(), action);
  assert.deepEqual(f.state().balance, { physical: 1, reserved: 1, minimum: 0 });
  await f.repo.orderAction(access(), action);
  assert.equal(f.state().movements.length, 1);
  await f.repo.confirmPayment(access(), {
    operationId: randomUUID(),
    orderId: order.id,
    methodId: paymentId,
    amountCents: "11000",
    reference: "Comprobante sintético de despacho",
  });
  await f.repo.orderAction(access(), { ...action, operationId: randomUUID(), action: "dispatch" });
  assert.deepEqual(f.state().balance, { physical: 0, reserved: 0, minimum: 0 });
});
test("Comercio: cancelar libera reserva, sin aumentar el stock físico", async () => {
  const f = fixture(),
    order = await f.repo.checkout(await input(f));
  await acceptShipping(f, order.id);
  await f.repo.orderAction(access(), {
    operationId: randomUUID(),
    orderId: order.id,
    action: "confirm",
    note: "Confirmación sintética",
  });
  const cancel = {
    operationId: randomUUID(),
    orderId: order.id,
    action: "cancel",
    note: "Cancelación sintética",
  };
  await f.repo.orderAction(access(), cancel);
  await f.repo.orderAction(access(), cancel);
  assert.deepEqual(f.state().balance, { physical: 1, reserved: 0, minimum: 0 });
  assert.equal(f.state().movements.length, 2);
});
test("Comercio: dos confirmaciones por la última unidad no pueden reservar ambas (adaptador serializado)", async () => {
  const f = fixture(),
    a = await f.repo.checkout(await input(f)),
    b = await f.repo.checkout(await input(f));
  await acceptShipping(f, a.id);
  await acceptShipping(f, b.id);
  const results = await Promise.allSettled(
    [a, b].map((o) =>
      f.repo.orderAction(access(), {
        operationId: randomUUID(),
        orderId: o.id,
        action: "confirm",
        note: "Ensayo última unidad",
      }),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(f.state().balance.reserved, 1);
});
test("Comercio: fallo de auditoría revierte reserva y estado", async () => {
  const f = fixture(),
    order = await f.repo.checkout(await input(f));
  await acceptShipping(f, order.id);
  f.flags.auditFails = true;
  await assert.rejects(
    f.repo.orderAction(access(), {
      operationId: randomUUID(),
      orderId: order.id,
      action: "confirm",
      note: "Ensayo rollback",
    }),
  );
  assert.equal(f.state().orders[0].status, "pending");
  assert.equal(f.state().balance.reserved, 0);
});
test("Comercio: ajustes no comprometen unidades reservadas y exigen motivo", async () => {
  const f = fixture();
  f.state().balance.reserved = 1;
  const request = {
    operationId: randomUUID(),
    variantId,
    kind: "adjustment",
    quantity: 0,
    minimum: 0,
    reason: "Ensayo sintético",
  };
  await assert.rejects(f.repo.adjustInventory(access(), request), { reason: "stock" });
  assert.equal(f.state().balance.physical, 1);
  await assert.rejects(f.repo.adjustInventory(access(), { ...request, reason: "" }));
});
test("Comercio: pagos manuales son idempotentes y no admiten exceso", async () => {
  const f = fixture(),
    order = await f.repo.checkout(await input(f));
  await acceptShipping(f, order.id);
  await f.repo.orderAction(access(), {
    operationId: randomUUID(),
    orderId: order.id,
    action: "confirm",
    note: "Confirmación sintética",
  });
  assert.equal(f.state().payments.length, 0);
  const payment = {
    operationId: randomUUID(),
    orderId: order.id,
    methodId: paymentId,
    amountCents: "11000",
    reference: "Comprobante de ensayo",
  };
  await f.repo.confirmPayment(access(), payment);
  await f.repo.confirmPayment(access(), payment);
  assert.equal(f.state().payments.length, 1);
  await assert.rejects(
    f.repo.confirmPayment(access(), { ...payment, operationId: randomUUID(), amountCents: "1" }),
    { reason: "state" },
  );
});
test("Comercio: revocación administrativa impide movimientos", async () => {
  const f = fixture();
  f.flags.authorized = false;
  await assert.rejects(
    f.repo.adjustInventory(access(), {
      operationId: randomUUID(),
      variantId,
      kind: "entry",
      quantity: 1,
      minimum: 0,
      reason: "Ingreso sintético",
    }),
  );
  assert.equal(f.state().movements.length, 0);
});
test("Comercio: SQL parametrizado y sin información pública de costos", async () => {
  const f = fixture(),
    request = await input(f);
  await f.repo.checkout(request);
  assert.ok(
    f.calls.every(
      (c) => !c.sql.includes(request.customer.name) && !c.sql.includes(request.customer.phone),
    ),
  );
  assert.ok(
    f.calls
      .filter((c) => c.sql.startsWith("SELECT v.id,p.name"))
      .every((c) => !c.sql.includes("acquisition_cost")),
  );
});
test("Carrito: persistencia, cambio de cantidades, límite y caducidad a 30 días", () => {
  const lines = changeCart([], variantId, 2);
  assert.deepEqual(readCart(writeCart(lines, 1000), 2000), lines);
  assert.deepEqual(readCart(writeCart(lines, 1000), 1001 + CART_DAYS * 86400000), []);
  assert.deepEqual(changeCart(lines, variantId, 0), []);
  assert.equal(cartSchema.safeParse([...lines, ...lines]).success, false);
  assert.throws(() => changeCart(lines, variantId, 100));
});
test("Carrito: datos corruptos, futuros y referencias caducadas no se aceptan", () => {
  assert.deepEqual(readCart("{not-json"), []);
  assert.deepEqual(readCart(writeCart([{ variantId, quantity: 1 }], 2000), 1000), []);
  assert.equal(readReceipt(null), null);
});
test("Configuración: no se inventan teléfono ni datos bancarios", () => {
  assert.equal(
    shopConfigurationSchema.safeParse({
      name: "Zuma",
      whatsapp: "",
      contactEmail: "",
      city: "",
      checkoutEnabled: false,
      announcement: "",
      heroTitle: "Colección",
      heroText: "",
    }).success,
    true,
  );
});
test("Rate limit: no utiliza una clave vacía", () => {
  assert.throws(() => rateSubject(new Request("http://127.0.0.1"), ""));
});
test("Contrato público rechaza costos internos", () => {
  assert.equal(shopProductSchema.safeParse({ acquisitionCostCents: "100" }).success, false);
});
test("Bolivia: sin ficha o migración de lanzamiento no hay nuevas solicitudes", async () => {
  const f = fixture();
  f.flags.launchReady = false;
  await assert.rejects(input(f), { reason: "unavailable" });
  f.flags.launchReady = true;
  f.flags.sellerComplete = false;
  await assert.rejects(input(f), { reason: "missing" });
  assert.equal(f.state().orders.length, 0);
});
test("Bolivia: una bandera comercial apagada prevalece sobre la casilla administrativa", async () => {
  const f = fixture();
  const before = process.env.ZUMA_LIVE_SALES_ENABLED;
  try {
    delete process.env.ZUMA_LIVE_SALES_ENABLED;
    await assert.rejects(input(f), { reason: "unavailable" });
  } finally {
    process.env.ZUMA_LIVE_SALES_ENABLED = before;
  }
});
test("Bolivia: país y departamento obligatorios, sin aceptar destinos extranjeros", async () => {
  const f = fixture(),
    value = await input(f);
  assert.equal(checkoutSchema.safeParse({ ...value, country: "PE" }).success, false);
  assert.equal(checkoutSchema.safeParse({ ...value, department: "Exterior" }).success, false);
  const { country, ...missing } = value;
  assert.equal(country, "BO");
  await assert.rejects(f.repo.checkout(missing), { reason: "missing" });
});
test("Bolivia: QR/transferencia exclusivamente; no publica datos bancarios antes del importe final", async () => {
  const f = fixture();
  f.payment.kind = "qr";
  f.payment.qrUrl = "https://example.invalid/synthetic-qr.webp";
  const q = await f.repo.quote({ lines: [{ variantId, quantity: 1 }], deliveryId, paymentId });
  assert.equal(q.payment.qrUrl, null);
  assert.doesNotMatch(q.payment.instructions, /No realizar cobros/);
  const receipt = await f.repo.checkout(await input(f));
  assert.equal(receipt.paymentEnabled, false);
  assert.equal(receipt.payment.qrUrl, null);
  f.payment.kind = "cash";
  await assert.rejects(input(f), { reason: "unavailable" });
});
test("Bolivia: no confirma ni cobra pedidos sin cotización y aceptación expresa", async () => {
  const f = fixture(),
    o = await f.repo.checkout(await input(f));
  const confirmation = {
    operationId: randomUUID(),
    orderId: o.id,
    action: "confirm",
    note: "Ensayo sintético",
  };
  await assert.rejects(f.repo.orderAction(access(), confirmation), { reason: "changed" });
  await assert.rejects(
    f.repo.confirmPayment(access(), {
      operationId: randomUUID(),
      orderId: o.id,
      methodId: paymentId,
      amountCents: "1",
      reference: "Ensayo no aceptado",
    }),
    { reason: "state" },
  );
  assert.equal(f.state().payments.length, 0);
  assert.equal(f.state().balance.reserved, 0);
});
test("Bolivia: el importe aceptado conserva costo y plazo y permite pagar después de reservar", async () => {
  const f = fixture(),
    request = await input(f),
    o = await f.repo.checkout(request);
  await acceptShipping(f, o.id);
  let receipt = await f.repo.receipt(request.operationId, request.receiptKey);
  assert.equal(receipt.totalCents, "11000");
  assert.equal(receipt.delivery.leadTime, "Plazo sintético");
  assert.equal(receipt.paymentEnabled, false);
  await f.repo.orderAction(access(), {
    operationId: randomUUID(),
    orderId: o.id,
    action: "confirm",
    note: "Confirmación sintética",
  });
  receipt = await f.repo.receipt(request.operationId, request.receiptKey);
  assert.equal(receipt.paymentEnabled, true);
  assert.equal(receipt.stage, "Pendiente de pago");
});
test("Bolivia: dos pedidos no pueden acreditar el mismo comprobante manual", async () => {
  const f = fixture();
  f.state().balance.physical = 2;
  const a = await f.repo.checkout(await input(f)),
    b = await f.repo.checkout(await input(f));
  for (const o of [a, b]) {
    await acceptShipping(f, o.id);
    await f.repo.orderAction(access(), {
      operationId: randomUUID(),
      orderId: o.id,
      action: "confirm",
      note: "Ensayo sintético",
    });
  }
  const results = await Promise.allSettled(
    [a, b].map((o) =>
      f.repo.confirmPayment(access(), {
        operationId: randomUUID(),
        orderId: o.id,
        methodId: paymentId,
        amountCents: "11000",
        reference: "Referencia sintética única",
      }),
    ),
  );
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(f.state().payments.length, 1);
});
test("Bolivia: seguimiento revocable y autorizado, revisión no paga y entrega exige envío", async () => {
  const f = fixture(),
    o = await f.repo.checkout(await input(f));
  await acceptShipping(f, o.id);
  await f.repo.orderAction(access(), {
    operationId: randomUUID(),
    orderId: o.id,
    action: "confirm",
    note: "Confirmación sintética",
  });
  const step = {
    operationId: randomUUID(),
    orderId: o.id,
    action: "payment_review",
    note: "Comprobante sintético pendiente",
  };
  await f.repo.fulfillmentAction(access(), step);
  await f.repo.fulfillmentAction(access(), step);
  assert.equal(f.state().fulfillment.length, 1);
  assert.equal(f.state().payments.length, 0);
  await assert.rejects(
    f.repo.fulfillmentAction(access(), { ...step, operationId: randomUUID(), action: "preparing" }),
    { reason: "state" },
  );
  await assert.rejects(
    f.repo.fulfillmentAction(access(), { ...step, operationId: randomUUID(), action: "delivered" }),
    { reason: "state" },
  );
  await f.repo.confirmPayment(access(), {
    operationId: randomUUID(),
    orderId: o.id,
    methodId: paymentId,
    amountCents: "11000",
    reference: "Referencia sintética",
  });
  await f.repo.fulfillmentAction(access(), {
    ...step,
    operationId: randomUUID(),
    action: "preparing",
  });
  await f.repo.orderAction(access(), {
    operationId: randomUUID(),
    orderId: o.id,
    action: "dispatch",
    note: "Envío sintético",
  });
  const delivered = { ...step, operationId: randomUUID(), action: "delivered" };
  await f.repo.fulfillmentAction(access(), delivered);
  await f.repo.fulfillmentAction(access(), delivered);
  assert.equal(f.state().fulfillment.length, 3);
  f.flags.authorized = false;
  await assert.rejects(f.repo.fulfillmentAction(access(), { ...step, operationId: randomUUID() }));
  assert.equal(f.state().fulfillment.length, 3);
});
