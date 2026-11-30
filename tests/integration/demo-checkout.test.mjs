import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { commerceFixture, commerceIntegrationSkip } from "./commerce-fixture.mjs";
import { CommerceRepository } from "../../src/repositories/commerce.ts";
import { prepareDemo, cleanDemo } from "../../scripts/catalog/demo-checkout.mjs";
import { DEMO_CUSTOMER, DEMO_PAYMENT, DEMO_DELIVERY } from "../../src/config/demo-checkout.ts";
import { catalogApprovalHttpAcceptance } from "./catalog-approval-http.mjs";
test(
  "Demo real aislada: checkout, confirmación, idempotencia y limpieza sin movimientos ni notificaciones",
  { skip: commerceIntegrationSkip, timeout: 240000 },
  async () => {
    let f;
    const keys = [
      "NODE_ENV",
      "ZUMA_ENVIRONMENT",
      "ZUMA_DEV_PROJECT_REF",
      "ZUMA_DEV_AUTH_ORIGIN",
      "ZUMA_DEMO_CHECKOUT",
      "VERCEL",
    ];
    const before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      f = await commerceFixture({ extended: true, communications: true });
      const cookie = await f.login(),
        access = f.access(cookie),
        commerce = new CommerceRepository(f.pool, true);
      Object.assign(process.env, {
        NODE_ENV: "development",
        ZUMA_ENVIRONMENT: "development",
        ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
        ZUMA_DEV_AUTH_ORIGIN: f.origin,
        ZUMA_DEMO_CHECKOUT: "true",
      });
      delete process.env.VERCEL;
      const brand = randomUUID(),
        category = randomUUID(),
        product = randomUUID(),
        variant = randomUUID();
      await f.adminQuery(
        "INSERT INTO zuma.brands(id,name,slug) VALUES($1,'Marca de prueba','demo-brand')",
        [brand],
      );
      await f.adminQuery(
        "INSERT INTO zuma.categories(id,name,slug) VALUES($1,'Categoría de prueba','demo-category')",
        [category],
      );
      await f.adminQuery(
        "INSERT INTO zuma.products(id,name,slug,category_id,brand_id,status,primary_image_url,primary_image_alt) VALUES($1,'DATOS DE PRUEBA · Artículo','demo-product',$2,$3,'published','https://example.com/synthetic.webp','Imagen de prueba')",
        [product, category, brand],
      );
      await f.adminQuery(
        "INSERT INTO zuma.product_variants(id,product_id,sku,label,acquisition_cost_cents,regular_price_cents,availability_mode) VALUES($1,$2,'ZUMA-TEST-SYNTHETIC','Presentación sintética',5000,10000,'stock')",
        [variant, product],
      );
      await f.adminQuery("INSERT INTO zuma.inventory_balances(variant_id,physical) VALUES($1,12)", [
        variant,
      ]);
      const c = await f.pool.connect();
      try {
        await prepareDemo(c.query.bind(c));
        await prepareDemo(c.query.bind(c));
      } finally {
        c.release();
      }
      const configuration = await commerce.configuration();
      assert(configuration.checkoutEnabled);
      assert.equal(configuration.whatsapp, "");
      assert.equal(configuration.contactEmail, "");
      const request = {
          lines: [{ variantId: variant, quantity: 1 }],
          deliveryId: DEMO_DELIVERY.id,
          paymentId: DEMO_PAYMENT.id,
        },
        quote = await commerce.quote(request);
      const input = {
        ...request,
        operationId: randomUUID(),
        receiptKey: randomBytes(32).toString("hex"),
        quoteSha256: quote.sha256,
        customer: DEMO_CUSTOMER,
        acceptPolicies: true,
        promotionalConsent: false,
      };
      const order = await commerce.checkout(input);
      assert(order.number.startsWith("DEMO-"));
      assert.equal((await commerce.checkout(input)).id, order.id);
      assert.equal(order.whatsapp, "");
      await assert.rejects(
        commerce.checkout({
          ...input,
          operationId: randomUUID(),
          customer: { ...DEMO_CUSTOMER, name: "Dato personal no autorizado" },
        }),
      );
      await assert.rejects(
        commerce.quote({ ...request, lines: [{ variantId: variant, quantity: 13 }] }),
      );
      await assert.rejects(
        commerce.orderAction(f.access(new Headers()), {
          orderId: order.id,
          operationId: randomUUID(),
          action: "confirm",
          note: "DATOS DE PRUEBA",
        }),
      );
      const action = {
        orderId: order.id,
        operationId: randomUUID(),
        action: "confirm",
        note: "DATOS DE PRUEBA · Confirmación sin reserva",
      };
      assert.equal((await commerce.orderAction(access, action)).status, "confirmed");
      assert.equal((await commerce.orderAction(access, action)).status, "confirmed");
      await assert.rejects(
        commerce.confirmPayment(access, {
          orderId: order.id,
          operationId: randomUUID(),
          methodId: DEMO_PAYMENT.id,
          amountCents: "10000",
          reference: "DATOS DE PRUEBA",
        }),
      );
      await assert.rejects(
        commerce.orderAction(access, { ...action, operationId: randomUUID(), action: "dispatch" }),
      );
      assert.deepEqual(
        (
          await f.adminQuery(
            "SELECT physical,reserved FROM zuma.inventory_balances WHERE variant_id=$1",
            [variant],
          )
        ).rows[0],
        { physical: 12, reserved: 0 },
      );
      assert.equal(
        (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.notification_outbox")).rows[0]
          .count,
        0,
      );
      assert.equal(
        (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.inventory_movements")).rows[0]
          .count,
        0,
      );
      delete process.env.ZUMA_DEMO_CHECKOUT;
      await assert.rejects(commerce.orderAction(access, { ...action, operationId: randomUUID() }));
      await assert.rejects(commerce.receipt(input.operationId, input.receiptKey));
      const inspected = await cleanDemo(f.adminQuery);
      assert.equal(inspected.demoOrders, 1);
      assert.equal(inspected.deleted, 0);
      assert.equal((await cleanDemo(f.adminQuery, true)).deleted, 1);
      assert.equal((await cleanDemo(f.adminQuery, true)).deleted, 0);
      await catalogApprovalHttpAcceptance(f, null, null, {
        interact: async (origin) => {
          const send = async (action, body, cookie = "") =>
            fetch(origin + action, {
              method: "POST",
              headers: {
                origin,
                "content-type": "application/json",
                ...(cookie ? { cookie } : {}),
              },
              body: JSON.stringify(body),
              signal: AbortSignal.timeout(30000),
            });
          const catalog = await fetch(origin + "/catalogo");
          assert.equal(catalog.status, 200);
          assert((await catalog.text()).includes("DATOS DE PRUEBA"));
          const quoted = await send("/api/shop/quote", request);
          assert.equal(quoted.status, 200);
          const price = await quoted.json();
          const httpInput = { ...input, operationId: randomUUID(), quoteSha256: price.sha256 };
          const created = await send("/api/shop/checkout", httpInput);
          assert.equal(created.status, 201);
          const receipt = await created.json();
          assert(receipt.number.startsWith("DEMO-"));
          const signin = await send("/api/auth/sign-in/email", f.syntheticLogin());
          assert.equal(signin.status, 200);
          const cookie = signin.headers
            .getSetCookie()
            .map((c) => c.split(";")[0])
            .join("; ");
          assert(cookie);
          const detail = await fetch(origin + "/admin/pedidos/" + receipt.id, {
            headers: { cookie },
          });
          assert.equal(detail.status, 200);
          const html = await detail.text();
          assert(html.includes("Confirmar simulación sin reservar"));
          assert(!html.includes(f.syntheticLogin().password));
          const confirm = await send(
            "/api/admin/commerce/order",
            {
              orderId: receipt.id,
              operationId: randomUUID(),
              action: "confirm",
              note: "DATOS DE PRUEBA · Confirmación HTTP sin reserva",
            },
            cookie,
          );
          assert.equal(confirm.status, 200);
          assert.equal(
            (await f.adminQuery("SELECT status FROM zuma.shop_orders WHERE id=$1", [receipt.id]))
              .rows[0].status,
            "confirmed",
          );
          assert.deepEqual(
            (
              await f.adminQuery(
                "SELECT physical,reserved FROM zuma.inventory_balances WHERE variant_id=$1",
                [variant],
              )
            ).rows[0],
            { physical: 12, reserved: 0 },
          );
          assert.equal(
            (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.notification_outbox"))
              .rows[0].count,
            0,
          );
        },
      });
      assert.equal((await cleanDemo(f.adminQuery, true)).deleted, 1);
      await f.verifyOriginal();
      await f.close();
      await f.verifyRemoved();
      f = null;
    } finally {
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
      await f?.close();
    }
  },
);
