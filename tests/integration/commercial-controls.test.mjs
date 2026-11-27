import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { commerceFixture, commerceIntegrationSkip } from "./commerce-fixture.mjs";
import { CommerceRepository } from "../../src/repositories/commerce.ts";
import { CatalogRepository } from "../../src/repositories/catalog.ts";
import { PromotionRepository } from "../../src/repositories/promotions.ts";
import { verifyControlsStructure } from "../../scripts/db/commercial-controls-contract.mjs";

test(
  "Controles comerciales reales: campañas, cupos, revisión y privacidad aislados",
  { skip: commerceIntegrationSkip, timeout: 360000 },
  async (t) => {
    let f;
    try {
      f = await commerceFixture({
        extended: true,
        onDatabaseError: (code) => t.diagnostic("SQLSTATE controlado: " + code),
        beforeControls: async (query) => {
          await query(`WITH category AS (INSERT INTO zuma.categories(id,name,slug) VALUES(gen_random_uuid(),'Categoría heredada sintética','heredada-sintetica') RETURNING id),
          product AS (INSERT INTO zuma.products(id,category_id,name,slug,status) SELECT gen_random_uuid(),id,'Producto heredado sintético','producto-heredado-sintetico','draft' FROM category RETURNING id),
          variant AS (INSERT INTO zuma.product_variants(id,product_id,sku,label,acquisition_cost_cents,regular_price_cents,availability_mode) SELECT gen_random_uuid(),id,'LEGACY-SYNTHETIC','Heredada',100,10999,'on_request' FROM product RETURNING id),
          delivery AS (INSERT INTO zuma.delivery_methods(id,name,kind,instructions,fee_cents) VALUES(gen_random_uuid(),'Heredado','pickup','Solo prueba',0) RETURNING id),
          payment AS (INSERT INTO zuma.payment_methods(id,name,kind,instructions) VALUES(gen_random_uuid(),'Heredado','cash','Solo prueba') RETURNING id),
          request AS (INSERT INTO zuma.shop_orders(id,number,operation_id,request_sha256,receipt_sha256,customer_name,phone,email,address,city,notes,delivery_method_id,payment_method_id,delivery_snapshot,payment_snapshot,subtotal_cents,delivery_cents,total_cents,policy_versions)
            SELECT gen_random_uuid(),'LEGACY-SYNTHETIC',gen_random_uuid(),repeat('a',64),repeat('b',64),'Cliente heredado sintético','59170000002','','','','',delivery.id,payment.id,'{}'::jsonb,'{}'::jsonb,32997,0,32997,'[]'::jsonb FROM delivery CROSS JOIN payment RETURNING id)
          INSERT INTO zuma.shop_order_lines(id,order_id,variant_id,product_name,variant_label,sku,availability_mode,quantity,unit_cents,total_cents) SELECT gen_random_uuid(),request.id,variant.id,'Producto heredado sintético','Heredada','LEGACY-SYNTHETIC','on_request',3,10999,32997 FROM request CROSS JOIN variant`);
        },
      });
      const access = f.access(await f.login()),
        commerce = new CommerceRepository(f.pool, true),
        catalog = new CatalogRepository(f.pool),
        promotions = new PromotionRepository(f.pool);
      const verified = await verifyControlsStructure(async (sql, values) => {
        const result = await f.adminQuery(
          sql.replace(/'zuma'/g, "'" + f.namespace + "'"),
          values?.map((v) =>
            typeof v === "string" && v.startsWith("zuma.") ? f.namespace + v.slice(4) : v,
          ),
        );
        return {
          ...result,
          rows: result.rows.map((row) => ({
            ...row,
            ...(typeof row.definition === "string"
              ? { definition: row.definition.replaceAll(f.namespace + ".", "zuma.") }
              : {}),
          })),
        };
      });
      await t.test(
        "Contrato 6 en PostgreSQL 17: 19 tablas comerciales, 29 claves y permisos por columna",
        () => {
          assert.equal(verified.tables, 19);
          assert.equal(verified.foreignKeys, 29);
          assert.equal(verified.columnPrivilegesVerified, true);
        },
      );
      await t.test(
        "Migración con datos: conserva el pedido anterior y su igualdad monetaria, sin descuentos nuevos",
        async () => {
          const row = (
            await f.adminQuery(
              "SELECT l.quantity,l.unit_cents::text AS unit,l.total_cents::text AS total,l.discount_cents::text AS discount,l.promotion_snapshot,o.current_revision_id FROM zuma.shop_order_lines l JOIN zuma.shop_orders o ON o.id=l.order_id WHERE o.number='LEGACY-SYNTHETIC'",
            )
          ).rows[0];
          assert.equal(row.quantity, 3);
          assert.equal(row.unit, "10999");
          assert.equal(row.total, "32997");
          assert.equal(row.discount, "0");
          assert.equal(row.promotion_snapshot, null);
          assert.equal(row.current_revision_id, null);
        },
      );
      const category = await catalog.categories.create({
        name: "Categoría sintética de campañas",
        slug: "ensayo-campanas",
      });
      const productInput = {
        name: "Producto sintético de campañas",
        slug: "producto-ensayo-campanas",
        description: "No comercial",
        categoryId: category.id,
        brandId: null,
        status: "draft",
        primaryImage: {
          url: "https://images.example.invalid/synthetic.webp",
          alt: "Referencia HTTPS ficticia de prueba",
        },
      };
      const product = await catalog.createProduct(productInput);
      const variantInput = {
        sku: "SYNTHETIC-CAMPAIGN-1",
        label: "Presentación sintética",
        acquisitionCostCents: "3000",
        regularPriceCents: "10000",
        availabilityMode: "on_request",
        isActive: true,
      };
      const variant = await catalog.createVariant(product.id, variantInput);
      await catalog.updateProduct(product.id, { ...productInput, status: "published" });
      const delivery = {
        id: randomUUID(),
        name: "Recojo sintético",
        kind: "pickup",
        instructions: "No es una dirección comercial",
        feeCents: "0",
        isActive: true,
      };
      const payment = {
        id: randomUUID(),
        name: "Efectivo sintético",
        kind: "cash",
        instructions: "No cobrar",
        qrUrl: null,
        isActive: true,
      };
      await commerce.saveSettings(access, "delivery", delivery);
      await commerce.saveSettings(access, "payment", payment);
      for (const slug of [
        "privacidad",
        "condiciones",
        "entregas",
        "cancelaciones",
        "devoluciones",
      ]) {
        await commerce.saveSettings(access, "policy", {
          id: randomUUID(),
          operationId: randomUUID(),
          slug,
          title: "Documento sintético",
          content: "Solo prueba de integración; no es una política aprobada.",
          publish: true,
        });
      }
      await commerce.saveSettings(access, "configuration", {
        name: "Comercio sintético",
        whatsapp: "",
        contactEmail: "",
        city: "Ensayo",
        checkoutEnabled: true,
        announcement: "",
        heroTitle: "Solo pruebas",
        heroText: "",
      });
      const campaign = {
        id: randomUUID(),
        operationId: randomUUID(),
        expectedVersion: 0,
        name: "Campaña sintética cupo único",
        kind: "percentage",
        value: "20",
        startsAt: new Date(Date.now() - 60000).toISOString(),
        endsAt: new Date(Date.now() + 3600000).toISOString(),
        perOrderLimit: 1,
        unitLimit: 1,
        isActive: true,
        targets: [{ productId: product.id, variantId: null }],
      };
      await t.test(
        "Campaña idempotente: repetir no incrementa versión y otros datos no reutilizan operación",
        async () => {
          await promotions.save(access, campaign);
          await promotions.save(access, campaign);
          assert.equal((await promotions.list())[0].version, 1);
          await assert.rejects(
            promotions.save(access, { ...campaign, name: "Otros datos sintéticos" }),
          );
          await assert.rejects(
            promotions.save(f.access(new Headers()), { ...campaign, operationId: randomUUID() }),
          );
        },
      );
      const quoteInput = {
        lines: [{ variantId: variant.id, quantity: 1 }],
        deliveryId: delivery.id,
        paymentId: payment.id,
      };
      const request = async () => ({
        ...quoteInput,
        operationId: randomUUID(),
        receiptKey: randomBytes(32).toString("hex"),
        quoteSha256: (await commerce.quote(quoteInput)).sha256,
        customer: {
          name: "Cliente sintético",
          phone: "59170000001",
          email: "",
          address: "",
          city: "",
          notes: "No entregar",
        },
        acceptPolicies: true,
        promotionalConsent: true,
      });
      const first = await request(),
        second = await request();
      await t.test(
        "Descuento parcial real: una unidad elegible y otra normal, con suma histórica exacta",
        async () => {
          const input = { ...quoteInput, lines: [{ variantId: variant.id, quantity: 2 }] },
            quote = await commerce.quote(input);
          assert.equal(quote.totalCents, "18000");
          assert.equal(quote.lines[0].discountCents, "2000");
          assert.equal(quote.lines[0].promotion.units, 1);
          const saved = await commerce.checkout({
            ...first,
            ...input,
            operationId: randomUUID(),
            receiptKey: randomBytes(32).toString("hex"),
            quoteSha256: quote.sha256,
          });
          assert.equal(saved.totalCents, "18000");
          const row = (
            await f.adminQuery(
              "SELECT unit_cents::text AS unit,discount_cents::text AS discount,total_cents::text AS total FROM zuma.shop_order_lines WHERE order_id=$1",
              [saved.id],
            )
          ).rows[0];
          assert.equal(row.unit, "10000");
          assert.equal(row.discount, "2000");
          assert.equal(row.total, "18000");
          assert.equal((await commerce.cart(input.lines))[0].totalCents, "18000");
        },
      );
      const [one, two] = await Promise.all([commerce.checkout(first), commerce.checkout(second)]);
      await t.test(
        "Solicitudes pendientes no consumen cupos y conservan precio promocional histórico",
        async () => {
          assert.equal(one.totalCents, "8000");
          assert.equal(two.totalCents, "8000");
          assert.equal((await promotions.list())[0].unitsConsumed, 0);
          assert.equal((await commerce.order(one.id)).lines[0].promotion.id, campaign.id);
        },
      );
      let winning, pending;
      await t.test(
        "Concurrencia real: dos confirmaciones por el último cupo, exactamente una gana",
        async () => {
          const outcomes = await Promise.allSettled(
            [one, two].map((o) =>
              commerce.orderAction(access, {
                operationId: randomUUID(),
                orderId: o.id,
                action: "confirm",
                note: "Confirmación sintética",
              }),
            ),
          );
          assert.equal(outcomes.filter((o) => o.status === "fulfilled").length, 1);
          const index = outcomes.findIndex((o) => o.status === "fulfilled");
          winning = [one, two][index];
          pending = [one, two][1 - index];
          assert.equal((await promotions.list())[0].unitsConsumed, 1);
          assert.equal(
            (
              await f.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.promotion_allocations WHERE released_at IS NULL",
              )
            ).rows[0].count,
            1,
          );
          await assert.rejects(
            commerce.orderAction(access, {
              operationId: randomUUID(),
              orderId: pending.id,
              action: "confirm",
              note: "Verificar cupo agotado sin contención",
            }),
            { reason: "changed" },
          );
        },
      );
      await t.test(
        "Cancelación libera el cupo una sola vez y permite confirmar la solicitud pendiente",
        async () => {
          const cancel = {
            operationId: randomUUID(),
            orderId: winning.id,
            action: "cancel",
            note: "Cancelación sintética",
          };
          await commerce.orderAction(access, cancel);
          await commerce.orderAction(access, cancel);
          assert.equal((await promotions.list())[0].unitsConsumed, 0);
          await commerce.orderAction(access, {
            operationId: randomUUID(),
            orderId: pending.id,
            action: "confirm",
            note: "Confirmación sintética tras liberación",
          });
          assert.equal((await promotions.list())[0].unitsConsumed, 1);
        },
      );
      const original = await request(),
        order = await commerce.checkout(original);
      await catalog.updateVariant(variant.id, { ...variantInput, regularPriceCents: "11000" });
      const revisionInput = {
        operationId: randomUUID(),
        orderId: order.id,
        ...quoteInput,
        reason: "Actualización sintética de precio",
      };
      let revision;
      await t.test(
        "Revisión inmutable e idempotente: un cambio de precio no se confirma ni sobrescribe la solicitud original",
        async () => {
          await assert.rejects(
            commerce.orderAction(access, {
              operationId: randomUUID(),
              orderId: order.id,
              action: "confirm",
              note: "Intento sintético sin aceptación",
            }),
            { reason: "changed" },
          );
          revision = await commerce.reviseOrder(access, revisionInput);
          assert.equal((await commerce.reviseOrder(access, revisionInput)).id, revision.id);
          assert.equal((await commerce.order(order.id)).totalCents, "11000");
          assert.equal(
            (
              await f.adminQuery(
                "SELECT unit_cents::text AS amount FROM zuma.shop_order_lines WHERE order_id=$1",
                [order.id],
              )
            ).rows[0].amount,
            "10000",
          );
          await assert.rejects(
            commerce.reviseOrder(access, {
              ...revisionInput,
              lines: [{ variantId: variant.id, quantity: 2 }],
            }),
            { reason: "conflict" },
          );
          await assert.rejects(
            commerce.orderAction(access, {
              operationId: randomUUID(),
              orderId: order.id,
              action: "confirm",
              note: "Revisión todavía no aceptada",
            }),
            { reason: "changed" },
          );
        },
      );
      await t.test(
        "Aceptación exige referencia privada y revisión actual; confirmación y pago usan el importe revisado",
        async () => {
          await assert.rejects(
            commerce.customerAcceptRevision({
              operationId: original.operationId,
              receiptKey: randomBytes(32).toString("hex"),
              revisionId: revision.id,
            }),
            { reason: "missing" },
          );
          await assert.rejects(
            commerce.customerAcceptRevision({
              operationId: original.operationId,
              receiptKey: original.receiptKey,
              revisionId: randomUUID(),
            }),
            { reason: "state" },
          );
          const accepted = await commerce.customerAcceptRevision({
            operationId: original.operationId,
            receiptKey: original.receiptKey,
            revisionId: revision.id,
          });
          assert.equal(accepted.revision.accepted, true);
          assert.equal(accepted.totalCents, "11000");
          await commerce.orderAction(access, {
            operationId: randomUUID(),
            orderId: order.id,
            action: "confirm",
            note: "Revisión aceptada por cliente sintético",
          });
          await assert.rejects(
            commerce.confirmPayment(access, {
              operationId: randomUUID(),
              orderId: order.id,
              methodId: payment.id,
              amountCents: "11001",
              reference: "Pago sintético excesivo",
            }),
            { reason: "state" },
          );
          await commerce.confirmPayment(access, {
            operationId: randomUUID(),
            orderId: order.id,
            methodId: payment.id,
            amountCents: "11000",
            reference: "Pago sintético, no es dinero real",
          });
          assert.equal((await commerce.order(order.id)).paidCents, "11000");
          assert.equal(
            (await commerce.orders()).find((o) => o.id === order.id).totalCents,
            "11000",
          );
          const safe = JSON.stringify(accepted);
          assert.equal(
            /customer_name|receipt_sha256|acquisitionCost|Cliente sintético|59170000001/.test(safe),
            false,
          );
        },
      );
      await t.test(
        "Privacidad: retiro voluntario con historial, reintento sin duplicados y atención administrativa",
        async () => {
          const value = {
            operationId: original.operationId,
            receiptKey: original.receiptKey,
            requestOperationId: randomUUID(),
            kind: "withdrawal",
            request: "Retirada promocional sintética",
          };
          await commerce.requestPrivacy(value);
          await commerce.requestPrivacy(value);
          assert.equal((await commerce.privacyRequests()).length, 1);
          assert.equal((await commerce.customerContacts())[0].promotionalConsent, false);
          await assert.rejects(
            commerce.requestPrivacy({ ...value, request: "Otros datos sintéticos" }),
            { reason: "conflict" },
          );
          const item = (await commerce.privacyRequests())[0],
            resolution = {
              id: item.id,
              operationId: randomUUID(),
              resolution: "Retirada aplicada y atención sintética registrada",
            };
          await commerce.resolvePrivacy(access, resolution);
          await commerce.resolvePrivacy(access, resolution);
          assert.ok((await commerce.privacyRequests())[0].resolvedAt);
          const administrative = {
            orderId: order.id,
            operationId: randomUUID(),
            kind: "access",
            request: "Solicitud sintética comunicada al administrador",
          };
          await commerce.recordAdministrativePrivacy(access, administrative);
          await commerce.recordAdministrativePrivacy(access, administrative);
          assert.equal((await commerce.privacyRequests()).length, 2);
          await assert.rejects(
            commerce.recordAdministrativePrivacy(f.access(new Headers()), {
              ...administrative,
              operationId: randomUUID(),
            }),
          );
        },
      );
      await t.test(
        "Orden por precio utiliza ofertas reales; la proyección pública no incluye costos",
        async () => {
          const input = {
            ...campaign,
            id: randomUUID(),
            operationId: randomUUID(),
            name: "Oferta sintética adicional",
            value: "50",
            unitLimit: 10,
            targets: [{ productId: null, variantId: variant.id }],
          };
          await promotions.save(access, input);
          const another = await catalog.createProduct({
            ...productInput,
            name: "Segundo producto sintético",
            slug: "segundo-producto-sintetico",
          });
          await catalog.createVariant(another.id, {
            ...variantInput,
            sku: "SYNTHETIC-CAMPAIGN-2",
            regularPriceCents: "9000",
          });
          await catalog.updateProduct(another.id, {
            ...productInput,
            name: another.name,
            slug: another.slug,
            status: "published",
          });
          const catalogued = await commerce.catalog({ sort: "price_asc" });
          assert.equal(catalogued.products[0].id, product.id);
          assert.equal(catalogued.products[0].variants[0].sellingPriceCents, "5500");
          assert.equal(JSON.stringify(catalogued).includes("acquisitionCost"), false);
          await catalog.createVariant(product.id, {
            ...variantInput,
            sku: "SYNTHETIC-LOWEST-NO-OFFER",
            regularPriceCents: "1000",
          });
          const offered = await commerce.catalog({ offers: true });
          assert.equal(offered.products.length, 1);
          assert.equal(offered.products[0].id, product.id);
        },
      );
      await t.test(
        "Permisos reales: no se reescriben revisiones, consentimientos ni importes originales",
        async () => {
          const c = await f.pool.connect();
          try {
            for (const sql of [
              "UPDATE zuma.order_revisions SET lines='[]'::jsonb",
              "DELETE FROM zuma.consent_events",
              "UPDATE zuma.shop_order_lines SET unit_cents=1",
              "UPDATE zuma.shop_orders SET total_cents=1",
            ]) {
              await assert.rejects(c.query(sql));
            }
          } finally {
            c.release();
          }
        },
      );
      await f.verifyOriginal();
    } finally {
      if (f) {
        await f.close();
        await f.verifyRemoved();
        t.diagnostic(
          "Esquema sintético eliminado, datos originales intactos y conexiones cerradas",
        );
      }
    }
  },
);
