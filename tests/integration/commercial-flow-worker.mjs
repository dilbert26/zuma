import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import sharp from "sharp";
import { commerceFixture, commerceIntegrationSkip } from "./commerce-fixture.mjs";
import { launchWebFixture } from "./launch-web-fixture.mjs";
import { CatalogRepository } from "../../src/repositories/catalog.ts";
import { CommerceRepository } from "../../src/repositories/commerce.ts";
import { CatalogApprovalRepository } from "../../src/repositories/catalog-approval.ts";
import { ProductPhotos } from "../../src/services/administration/product-photos.ts";
import { ProductPhotoRepository } from "../../src/repositories/product-photos.ts";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import { catalogSourceItemSchema } from "../../src/schemas/catalog-import.ts";
import { approvedMigrationSource } from "../../scripts/catalog/approval-contract.mjs";
import { loadProductStorage } from "../../src/lib/product-storage.ts";
import { photoUrl } from "../../src/schemas/product-photos.ts";
import { changeCart, readCart, writeCart, cartMatchesReceipt } from "../../src/lib/cart.ts";

test(
  "PostgreSQL y HTTP compilado: aprobación documental hasta despacho sin sobreventa",
  { skip: commerceIntegrationSkip, timeout: 540000 },
  async (t) => {
    let f, web, storage, objectKey, integrity, productId, variantId;
    let ownsObject = false,
      cookie = "",
      phase = "setup";
    const sqlErrors = [];
    const listener = createServer();
    await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + listener.address().port;
    await new Promise((resolve) => listener.close(resolve));
    async function request(route, body, authenticated = false, headers = {}) {
      return fetch(origin + route, {
        method: body === undefined ? "GET" : "POST",
        redirect: "manual",
        headers: {
          origin,
          ...(authenticated && cookie ? { cookie } : {}),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...headers,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(45000),
      });
    }
    async function post(route, value, authenticated = false) {
      const response = await request(route, value, authenticated);
      assert(response.ok, "http_operation_rejected");
      return response.json();
    }
    const balance = () =>
      f
        .adminQuery("SELECT physical,reserved FROM zuma.inventory_balances WHERE variant_id=$1", [
          variantId,
        ])
        .then((r) => r.rows[0]);
    try {
      await approvedMigrationSource();
      f = await commerceFixture({
        extended: true,
        communications: true,
        origin,
        onDatabaseError: (code) => sqlErrors.push(code),
      });
      for (const name of ["0008_catalog_sources.sql", "0009_catalog_commercial_approvals.sql"]) {
        await f.adminQuery(
          await readFile(new URL("../../src/db/migrations/" + name, import.meta.url), "utf8"),
        );
      }
      const access = f.access(await f.login()),
        catalog = new CatalogRepository(f.pool, undefined, true),
        approvals = new CatalogApprovalRepository(f.pool),
        commerce = new CommerceRepository(f.pool, true),
        brand = await catalog.brands.create({ name: "Marca sintética", slug: "marca-sintetica" }),
        category = await catalog.categories.create({
          name: "Perfumes sintéticos",
          slug: "perfumes-sinteticos",
        });
      productId = randomUUID();
      const sourceId = randomUUID(),
        batchId = randomUUID(),
        hash = digest(sourceId);
      const evidence = {
        brand: "esika",
        code: "99001",
        name: "PRUEBA AISLADA · Producto documental",
        category: "perfumes",
        description: "Artículo exclusivamente sintético. No comercializar",
        specifications: {
          kind: "individual",
          saleUnit: "unit",
          netContent: { value: "50", unit: "ml" },
          additionalDeclaredContents: [],
          pieces: null,
          dimensions: null,
          presentation: "Presentación sintética",
          variant: null,
          family: null,
          subcategory: null,
          material: null,
          components: [],
        },
        prices: [
          {
            currency: "BOB",
            regularCents: "15000",
            campaignCents: "11111",
            kind: "individual",
            basis: "per_item",
            minimumQuantity: null,
            conditions: "Referencia sintética sin vigencia comercial",
            campaign: "2026-18",
            page: 1,
            documentSha256: hash,
          },
        ],
        sources: [
          { document: "esika_202618.pdf", documentSha256: hash, page: 1, originalSha256: hash },
        ],
        confidence: "high",
        review: {
          state: "verified",
          method: "visual-original-and-ocr",
          notes: "Fixture sintético, no procede de la revista real",
        },
        photo: null,
      };
      catalogSourceItemSchema.parse(evidence);
      await f.adminQuery(
        "INSERT INTO zuma.catalog_import_batches(id,manifest_sha256,campaign,project_ref,operator_id,documents,rights_confirmed) VALUES($1,$2,'2026-18','emdbwbiybqbotwdtlula',$3,$4,true)",
        [
          batchId,
          hash,
          f.adminId,
          JSON.stringify([{ synthetic: true }, { synthetic: true }, { synthetic: true }]),
        ],
      );
      await f.adminQuery(
        "INSERT INTO zuma.products(id,brand_id,category_id,name,slug,description,status,is_featured) VALUES($1,$2,$3,$4,'producto-documental-sintetico',$5,'draft',false)",
        [productId, brand.id, category.id, evidence.name, evidence.description],
      );
      await f.adminQuery(
        "INSERT INTO zuma.catalog_source_items(id,batch_id,identity_sha256,request_sha256,brand,commercial_code,product_id,sale_unit,net_quantity,net_unit,specifications,evidence,state) VALUES($1,$2,$3,$4,'esika','99001',$5,'unit',50,'ml',$6,$7,'imported')",
        [
          sourceId,
          batchId,
          hash,
          digest(evidence),
          productId,
          JSON.stringify(evidence.specifications),
          JSON.stringify(evidence),
        ],
      );
      storage = await loadProductStorage(process.cwd());
      const photos = new ProductPhotos(new ProductPhotoRepository(f.pool, true), {
        ...storage,
        async upload(key, bytes) {
          assert(key.startsWith(`products/${productId}/`));
          objectKey = key;
          integrity = {
            sha256: createHash("sha256").update(bytes).digest("hex"),
            bytes: bytes.length,
          };
          assert.equal(
            await storage.verifyIfPresent(key, integrity.sha256, integrity.bytes),
            false,
          );
          await f.registerObject(key, integrity);
          ownsObject = true;
          const open = (
            await f.adminQuery(
              "SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name='zuma_commerce_acceptance_runtime' AND state='idle in transaction'",
            )
          ).rows[0].count;
          assert.equal(open, 0, "network_io_with_open_transaction");
          return storage.upload(key, bytes);
        },
      });
      phase = "approval";
      await t.test(
        "Aprobar y publicar solo el fixture: fotografía real, SKU único y precio explícito",
        async () => {
          assert.equal((await commerce.catalog()).products.length, 0);
          const image = await sharp({
            create: { width: 96, height: 96, channels: 3, background: { r: 243, g: 207, b: 219 } },
          })
            .png()
            .toBuffer();
          await photos.upload(
            access,
            productId,
            image,
            "image/png",
            "Imagen sintética de aceptación",
          );
          image.fill(0);
          const view = (await approvals.list(access, { q: "99001", photo: "verified" })).items[0];
          assert(view?.photo);
          assert.equal(view.historicalPrices[0].campaignCents, "11111");
          const decision = {
            operationId: randomUUID(),
            sourceId,
            commercialCode: "99001",
            brand: "esika",
            revision: view.revision,
            variant: {
              sku: "SYNTHETIC-99001",
              label: "50 ml sintéticos",
              acquisitionCostCents: "4321",
              regularPriceCents: "12500",
              availabilityMode: "stock",
              isActive: true,
            },
            stock: 1,
            identityConfirmed: true,
            photoApproved: true,
            activateTaxonomies: false,
            publish: true,
          };
          assert.equal(
            (await approvals.approve(access, { rows: [decision] })).rows[0].state,
            "approved",
          );
          assert.equal(
            (await approvals.approve(access, { rows: [decision] })).rows[0].state,
            "reused",
          );
          assert.equal(
            (await approvals.approve(access, { rows: [{ ...decision, stock: 2 }] })).rows[0].state,
            "rejected",
          );
          const row = (
            await f.adminQuery(
              "SELECT id,regular_price_cents::text AS price,acquisition_cost_cents::text AS cost FROM zuma.product_variants WHERE product_id=$1",
              [productId],
            )
          ).rows;
          assert.equal(row.length, 1);
          assert.equal(row[0].price, "12500");
          assert.equal(row[0].cost, "4321");
          variantId = row[0].id;
          assert.deepEqual(await balance(), { physical: 1, reserved: 0 });
          assert.equal(
            (
              await f.adminQuery(
                "SELECT evidence->'prices'->0->>'campaignCents' AS historical FROM zuma.catalog_source_items WHERE id=$1",
                [sourceId],
              )
            ).rows[0].historical,
            "11111",
          );
          const photo = await fetch(photoUrl(objectKey), { signal: AbortSignal.timeout(15000) });
          assert.equal(photo.status, 200);
          assert.equal(photo.headers.get("content-type"), "image/webp");
          await photo.body.cancel();
        },
      );
      const deliveryId = randomUUID(),
        paymentId = randomUUID();
      await commerce.saveSettings(access, "delivery", {
        id: deliveryId,
        name: "Recojo sintético",
        kind: "pickup",
        instructions: "Solo aceptación, no es un local real",
        feeCents: "0",
        isActive: true,
      });
      await commerce.saveSettings(access, "payment", {
        id: paymentId,
        name: "Efectivo sintético",
        kind: "cash",
        instructions: "No realizar cobros",
        qrUrl: null,
        isActive: true,
      });
      for (const slug of [
        "privacidad",
        "condiciones",
        "entregas",
        "cancelaciones",
        "devoluciones",
      ]) {
        await commerce.saveSettings(access, "policy", {
          id: randomUUID(),
          slug,
          title: "Política sintética " + slug,
          content: "Documento exclusivo de pruebas, no aprobado para uso comercial",
          publish: true,
          operationId: randomUUID(),
        });
      }
      await commerce.saveSettings(access, "configuration", {
        name: "Zuma sintético",
        whatsapp: "",
        contactEmail: "",
        city: "Solo pruebas",
        checkoutEnabled: true,
        announcement: "Sin ventas reales",
        heroTitle: "Aceptación comercial",
        heroText: "",
      });
      phase = "compiled_http";
      web = await launchWebFixture(f, storage, catalog);
      await t.test("Web compilada: catálogo, ficha y carrito sin datos privados", async () => {
        for (const route of [
          "/catalogo",
          "/producto/producto-documental-sintetico",
          "/carrito",
          "/checkout",
        ]) {
          const response = await request(route),
            html = await response.text();
          assert.equal(response.status, 200);
          assert(
            !html.includes("acquisitionCostCents") && !html.includes("acquisition_cost_cents"),
          );
        }
        const now = Date.now(),
          cart = changeCart([], variantId, 1),
          restored = readCart(writeCart(cart, now), now + 1000);
        assert.deepEqual(restored, cart);
        assert.deepEqual(readCart(writeCart(cart, now), now + 31 * 86400000), []);
        const resolved = await post("/api/shop/cart", restored);
        assert.equal(resolved[0].canBuy, true);
        assert.equal(resolved[0].priceCents, "12500");
        assert.equal(resolved[0].available, 1);
        assert.equal((await post("/api/shop/cart", [{ variantId, quantity: 2 }]))[0].canBuy, false);
      });
      phase = "checkout";
      const lines = [{ variantId, quantity: 1 }],
        quoteRequest = { lines, deliveryId, paymentId };
      let quote = await post("/api/shop/quote", quoteRequest);
      const checkout = () => ({
        operationId: randomUUID(),
        receiptKey: randomBytes(32).toString("hex"),
        quoteSha256: quote.sha256,
        ...quoteRequest,
        customer: {
          name: "Compradora sintética",
          phone: "59170000000",
          email: "",
          address: "",
          city: "",
          notes: "No entregar",
        },
        acceptPolicies: true,
        promotionalConsent: false,
      });
      await t.test(
        "Rechaza importes manipulados, falta de consentimiento y cotizaciones vencidas",
        async () => {
          assert.equal(
            (await request("/api/shop/checkout", { ...checkout(), totalCents: "1" })).status,
            400,
          );
          assert.equal(
            (await request("/api/shop/checkout", { ...checkout(), acceptPolicies: false })).status,
            400,
          );
          const stale = checkout();
          await f.adminQuery(
            "UPDATE zuma.product_variants SET regular_price_cents=12600 WHERE id=$1",
            [variantId],
          );
          assert.equal((await request("/api/shop/checkout", stale)).status, 409);
          await f.adminQuery(
            "UPDATE zuma.product_variants SET regular_price_cents=12500 WHERE id=$1",
            [variantId],
          );
          quote = await post("/api/shop/quote", quoteRequest);
          assert.equal(
            (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.shop_orders")).rows[0]
              .count,
            0,
          );
        },
      );
      const first = checkout(),
        second = checkout();
      let one, two;
      await t.test(
        "Dos envíos concurrentes de una operación crean un pedido; recuperación segura",
        async () => {
          const errorStart = sqlErrors.length;
          const responses = await Promise.all([
            request("/api/shop/checkout", first),
            request("/api/shop/checkout", first),
          ]);
          console.log(
            "COMMERCIAL_FLOW_DIAGNOSTIC:" +
              JSON.stringify({
                phase: "concurrent_checkout",
                statuses: responses.map((r) => r.status),
                sqlStates: sqlErrors.slice(errorStart),
              }),
          );
          assert(responses.some((r) => r.status === 201));
          const receipts = [];
          for (const response of responses) {
            const body = await response.json();
            if (response.status === 201) {
              receipts.push(body);
            } else {
              // El guard de destino añade latencia a cada consulta del ensayo.
              // Solo se admite el timeout de bloqueo conocido, nunca un 5xx
              // genérico como éxito. Se verifica persistencia antes del reintento.
              assert.equal(response.status, 503);
              assert(sqlErrors.slice(errorStart).includes("55P03"));
              assert.deepEqual(Object.keys(body), ["error"]);
              assert(body.error.includes("No se confirmó la operación"));
            }
          }
          one = receipts[0];
          assert(receipts.every((r) => r.id === one.id));
          assert.equal(
            (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.shop_orders")).rows[0]
              .count,
            1,
          );
          assert.equal(
            (
              await post("/api/shop/receipt", {
                operationId: first.operationId,
                receiptKey: first.receiptKey,
              })
            ).id,
            one.id,
          );
          assert.equal((await post("/api/shop/checkout", first)).id, one.id);
          two = await post("/api/shop/checkout", second);
          assert.notEqual(two.id, one.id);
          assert.equal(
            (
              await post("/api/shop/receipt", {
                operationId: first.operationId,
                receiptKey: first.receiptKey,
              })
            ).id,
            one.id,
          );
          assert.equal(
            (
              await request("/api/shop/receipt", {
                operationId: first.operationId,
                receiptKey: randomBytes(32).toString("hex"),
              })
            ).status,
            404,
          );
          assert.equal(
            (
              await request("/api/shop/checkout", {
                ...first,
                customer: { ...first.customer, name: "Otros datos sintéticos" },
              })
            ).status,
            409,
          );
          assert.equal(cartMatchesReceipt(lines, one.lines), true);
          assert.equal(one.totalCents, "12500");
          assert.deepEqual(await balance(), { physical: 1, reserved: 0 });
          assert.equal(
            (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.manual_payments")).rows[0]
              .count,
            0,
          );
          assert.equal((await commerce.notificationStatus(one.id)).lastError, "provider_missing");
        },
      );
      assert(one && two, "checkout_precondition_failed");
      phase = "administration";
      await t.test(
        "Login sintético, rutas privadas, CSRF y pedidos visibles al administrador",
        async () => {
          assert.equal((await request("/api/admin/commerce/order", {})).status, 401);
          const login = await request("/api/auth/sign-in/email", f.syntheticLogin());
          assert.equal(login.status, 200);
          await login.body.cancel();
          cookie = login.headers
            .getSetCookie()
            .map((v) => v.split(";")[0])
            .join("; ");
          assert(cookie.length > 0);
          const page = await request("/admin/pedidos/" + one.id, undefined, true);
          assert.equal(page.status, 200);
          assert((await page.text()).includes("Compradora sintética"));
          assert.equal(
            (
              await request("/api/admin/commerce/order", {}, true, {
                origin: "https://external.invalid",
              })
            ).status,
            403,
          );
          assert.equal((await request("/api/auth/sign-up/email", {})).status, 404);
        },
      );
      let winner, loser;
      const action = (orderId, kind) => ({
        operationId: randomUUID(),
        orderId,
        action: kind,
        note: "Operación exclusivamente sintética",
      });
      await t.test("Confirmación bloqueada si el precio cambió después del checkout", async () => {
        await f.adminQuery(
          "UPDATE zuma.product_variants SET regular_price_cents=12600 WHERE id=$1",
          [variantId],
        );
        assert.equal(
          (await request("/api/admin/commerce/order", action(one.id, "confirm"), true)).status,
          409,
        );
        assert.deepEqual(await balance(), { physical: 1, reserved: 0 });
        assert.equal((await commerce.order(one.id)).status, "pending");
        await f.adminQuery(
          "UPDATE zuma.product_variants SET regular_price_cents=12500 WHERE id=$1",
          [variantId],
        );
      });
      await t.test("Fallo de auditoría provoca rollback completo de reserva y estado", async () => {
        const failing = {
          connect: async () => {
            const client = await f.pool.connect();
            return {
              query: (sql, values) =>
                client.query(
                  sql.startsWith("INSERT INTO zuma.order_events") ? "SELECT 1/0" : sql,
                  sql.startsWith("INSERT INTO zuma.order_events") ? undefined : values,
                ),
              release: (discard) => client.release(discard),
            };
          },
        };
        await assert.rejects(
          new CommerceRepository(failing, true).orderAction(
            f.access(new Headers({ cookie })),
            action(one.id, "confirm"),
          ),
        );
        assert.deepEqual(await balance(), { physical: 1, reserved: 0 });
        assert.equal((await commerce.order(one.id)).status, "pending");
      });
      await t.test("Dos confirmaciones HTTP por la última unidad: solo una reserva", async () => {
        const orders = [one, two],
          responses = await Promise.all(
            orders.map((o) => request("/api/admin/commerce/order", action(o.id, "confirm"), true)),
          );
        assert.equal(responses.filter((r) => r.status === 200).length, 1);
        assert.equal(responses.filter((r) => r.status === 409).length, 1);
        for (const r of responses) {
          await r.arrayBuffer();
        }
        winner = orders[responses.findIndex((r) => r.status === 200)];
        loser = orders[responses.findIndex((r) => r.status === 409)];
        assert.deepEqual(await balance(), { physical: 1, reserved: 1 });
        assert.equal((await commerce.order(loser.id)).status, "pending");
        assert.equal((await post("/api/shop/cart", lines))[0].canBuy, false);
        assert.equal((await request("/api/shop/quote", quoteRequest)).status, 409);
        assert.equal((await request("/api/shop/checkout", checkout())).status, 409);
        assert.equal(
          (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.shop_orders")).rows[0].count,
          2,
        );
        assert.equal(
          (
            await request(
              "/api/admin/commerce/inventory",
              {
                operationId: randomUUID(),
                variantId,
                kind: "adjustment",
                quantity: 0,
                minimum: 0,
                reason: "No comprometer reservas",
              },
              true,
            )
          ).status,
          409,
        );
      });
      await t.test(
        "Cancelación libera reserva una vez; pago manual concurrente no se duplica",
        async () => {
          const cancel = action(winner.id, "cancel");
          await post("/api/admin/commerce/order", cancel, true);
          await post("/api/admin/commerce/order", cancel, true);
          assert.deepEqual(await balance(), { physical: 1, reserved: 0 });
          const confirm = action(loser.id, "confirm");
          await post("/api/admin/commerce/order", confirm, true);
          await post("/api/admin/commerce/order", confirm, true);
          const pay = {
            operationId: randomUUID(),
            orderId: loser.id,
            methodId: paymentId,
            amountCents: "12500",
            reference: "Comprobante sintético, sin cobro",
          };
          const paid = await Promise.all([
            request("/api/admin/commerce/payment-confirmation", pay, true),
            request("/api/admin/commerce/payment-confirmation", pay, true),
          ]);
          assert(paid.every((r) => r.status === 200));
          for (const r of paid) {
            await r.arrayBuffer();
          }
          assert.equal((await commerce.order(loser.id)).paidCents, "12500");
          assert.equal((await commerce.order(loser.id)).payments.length, 1);
          assert.equal(
            (
              await request(
                "/api/admin/commerce/payment-confirmation",
                { ...pay, operationId: randomUUID(), amountCents: "1" },
                true,
              )
            ).status,
            409,
          );
          assert.equal(
            (
              await request(
                "/api/admin/commerce/payment-confirmation",
                { ...pay, amountCents: "1" },
                true,
              )
            ).status,
            409,
          );
        },
      );
      await t.test(
        "Despacho idempotente: salida física única y rechazo de pedidos sin stock",
        async () => {
          const dispatch = action(loser.id, "dispatch");
          await post("/api/admin/commerce/order", dispatch, true);
          await post("/api/admin/commerce/order", dispatch, true);
          assert.deepEqual(await balance(), { physical: 0, reserved: 0 });
          assert.equal((await commerce.order(loser.id)).status, "dispatched");
          assert.equal((await request("/api/shop/checkout", checkout())).status, 409);
          assert.equal(
            (
              await request(
                "/api/admin/commerce/inventory",
                {
                  operationId: randomUUID(),
                  variantId,
                  kind: "exit",
                  quantity: 1,
                  minimum: 0,
                  reason: "No permitir negativo",
                },
                true,
              )
            ).status,
            409,
          );
          assert.equal(
            (await commerce.movements(variantId)).filter((m) => m.kind === "dispatch").length,
            1,
          );
          const publicProduct = await commerce.product("producto-documental-sintetico");
          assert.equal(publicProduct.variants[0].available, 0);
        },
      );
      await t.test("Logout revoca realmente la sesión HTTP sintética", async () => {
        assert.equal((await post("/api/auth/sign-out", {}, true)).revoked, true);
        assert.equal((await request("/api/admin/commerce/order", {}, true)).status, 401);
        assert.equal(
          (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.admin_auth_session")).rows[0]
            .count,
          1,
        ); // Solo la sesión de preparación, distinta de la HTTP.
      });
      await f.verifyOriginal();
    } catch {
      assert.fail("commercial_flow_failed:" + phase);
    } finally {
      await web?.close();
      let cleanupFailed = false;
      try {
        if (ownsObject) {
          if (await storage.verifyIfPresent(objectKey, integrity.sha256, integrity.bytes)) {
            await storage.remove(objectKey);
          }
          assert.equal(
            await storage.verifyIfPresent(objectKey, integrity.sha256, integrity.bytes),
            false,
          );
          await f.objectRemoved(objectKey);
        }
      } catch {
        cleanupFailed = true;
      }
      if (f) {
        await f.close(cleanupFailed);
        if (!cleanupFailed) {
          await f.verifyRemoved();
        }
      }
      assert.equal(cleanupFailed, false, "cleanup_incomplete_ledger_preserved");
      t.diagnostic("commercial_flow_resources_removed");
    }
  },
);
