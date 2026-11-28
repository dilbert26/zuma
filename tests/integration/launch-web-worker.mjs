import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash, createHmac } from "node:crypto";
import { createServer } from "node:net";
import sharp from "sharp";
import { commerceFixture, commerceIntegrationSkip } from "./commerce-fixture.mjs";
import { launchWebFixture } from "./launch-web-fixture.mjs";
import { launchBrowser } from "./launch-browser.mjs";
import { CatalogRepository } from "../../src/repositories/catalog.ts";
import { loadProductStorage } from "../../src/lib/product-storage.ts";
import { normalizePhoto } from "../../src/services/administration/photo-content.ts";
import { photoUrl } from "../../src/schemas/product-photos.ts";

test(
  "Lanzamiento: web compilada, compra móvil y administración con PostgreSQL y Storage reales",
  {
    skip:
      commerceIntegrationSkip ||
      (process.platform !== "win32"
        ? "Esta aceptación requiere Chrome instalado en Windows"
        : false),
    timeout: 480000,
  },
  async (t) => {
    let f,
      web,
      browser,
      storage,
      objectKey,
      integrity,
      ownsObject = false;
    let cookie = "",
      phase = "setup";
    const listener = createServer();
    await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
    const origin = "http://127.0.0.1:" + listener.address().port;
    await new Promise((resolve) => listener.close(resolve));
    async function request(route, body, authenticated = true, mime = "application/json") {
      return fetch(origin + route, {
        method: body === undefined ? "GET" : "POST",
        redirect: "manual",
        headers: {
          origin,
          ...(authenticated && cookie ? { cookie } : {}),
          ...(body === undefined ? {} : { "content-type": mime }),
        },
        body:
          body === undefined
            ? undefined
            : mime === "application/json"
              ? JSON.stringify(body)
              : new Uint8Array(body),
        signal: AbortSignal.timeout(45000),
      });
    }
    async function post(route, body, authenticated = true) {
      const response = await request(route, body, authenticated);
      assert(response.ok, "http_operation_failed:" + route + ":" + response.status);
      return response.json();
    }
    try {
      f = await commerceFixture({
        extended: true,
        communications: true,
        origin,
        singleConnection: true,
      });
      storage = await loadProductStorage(process.cwd());
      const catalog = new CatalogRepository(f.pool, undefined, true);
      web = await launchWebFixture(f, storage, catalog);
      phase = "authentication";
      await t.test(
        "HTTP real: login sintético, autorización, CSRF y registro público bloqueado",
        async () => {
          const login = await request("/api/auth/sign-in/email", f.syntheticLogin(), false);
          assert.equal(login.status, 200, "synthetic_http_login_failed");
          assert.equal((await login.json()).success, true);
          cookie = login.headers
            .getSetCookie()
            .map((v) => v.split(";")[0])
            .join("; ");
          assert(cookie.length > 0, "synthetic_cookie_missing");
          const forbidden = await request("/api/admin/commerce/inventory", {}, false);
          assert.equal(forbidden.status, 401);
          assert.equal((await request("/api/auth/sign-up/email", {}, false)).status, 404);
          const external = await fetch(origin + "/api/admin/commerce/inventory", {
            method: "POST",
            headers: {
              cookie,
              origin: "https://external.example.invalid",
              "content-type": "application/json",
            },
            body: "{}",
          });
          assert.equal(external.status, 403);
        },
      );
      const brand = await catalog.brands.create({
        name: "Marca sintética de lanzamiento",
        slug: "marca-lanzamiento",
      });
      const category = await catalog.categories.create({
        name: "Categoría sintética de lanzamiento",
        slug: "categoria-lanzamiento",
      });
      const png = await sharp({
        create: { width: 96, height: 96, channels: 3, background: { r: 244, g: 205, b: 220 } },
      })
        .png()
        .toBuffer();
      const photoId = randomUUID(),
        operationId = randomUUID();
      const manifest = {
        operationId,
        product: {
          name: "Producto sintético lanzamiento",
          slug: "producto-sintetico-lanzamiento",
          description: "No es mercadería real",
          brandId: brand.id,
          categoryId: category.id,
          status: "published",
          isFeatured: true,
        },
        variants: [
          {
            sku: "LAUNCH-SYNTHETIC-001",
            label: "Variante sintética",
            acquisitionCostCents: "4321",
            regularPriceCents: "12500",
            availabilityMode: "stock",
            isActive: true,
          },
        ],
        photos: [
          {
            id: photoId,
            sha256: createHash("sha256").update(png).digest("hex"),
            bytes: png.length,
            mime: "image/png",
            alt: "Fotografía sintética",
          },
        ],
      };
      let productId, variantId;
      phase = "product_creation";
      await t.test(
        "HTTP real: guardado único con fotografía, publicación y reintento sin duplicados",
        async () => {
          const started = await post("/api/admin/product-creations", manifest);
          productId = started.productId;
          objectKey = `products/${productId}/${photoId}.webp`;
          const normalized = await normalizePhoto(png, "image/png");
          integrity = { sha256: normalized.sha256, bytes: normalized.bytes };
          normalized.data.fill(0);
          assert.equal(
            await storage.verifyIfPresent(objectKey, integrity.sha256, integrity.bytes),
            false,
          );
          await f.registerObject(objectKey, integrity);
          ownsObject = true;
          assert.equal(
            (await f.adminQuery("SELECT status FROM zuma.products WHERE id=$1", [productId]))
              .rows[0].status,
            "draft",
          );
          const uploaded = await request(
            `/api/admin/product-creations?action=upload&id=${operationId}&photo=${photoId}`,
            png,
            true,
            "image/png",
          );
          assert.equal(uploaded.status, 200);
          assert.equal(
            (await post(`/api/admin/product-creations?action=finish&id=${operationId}`, {})).state,
            "completed",
          );
          assert.equal((await post("/api/admin/product-creations", manifest)).productId, productId);
          assert.equal(
            (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.products")).rows[0].count,
            1,
          );
          variantId = (
            await f.adminQuery("SELECT id FROM zuma.product_variants WHERE product_id=$1", [
              productId,
            ])
          ).rows[0].id;
          const image = await fetch(photoUrl(objectKey), { signal: AbortSignal.timeout(15000) });
          assert.equal(image.status, 200);
          assert.equal(image.headers.get("content-type"), "image/webp");
          await image.body.cancel();
        },
      );
      phase = "configuration";
      await post("/api/admin/commerce/inventory", {
        operationId: randomUUID(),
        variantId,
        kind: "entry",
        quantity: 2,
        minimum: 1,
        reason: "Entrada sintética de lanzamiento",
      });
      const deliveryId = randomUUID(),
        paymentId = randomUUID();
      await post("/api/admin/commerce/delivery", {
        id: deliveryId,
        name: "Recojo sintético",
        kind: "pickup",
        instructions: "No es un punto de venta real",
        feeCents: "0",
        isActive: true,
      });
      await post("/api/admin/commerce/payment", {
        id: paymentId,
        name: "Pago manual sintético",
        kind: "cash",
        instructions: "No efectuar cobros reales",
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
        await post("/api/admin/commerce/policy", {
          id: randomUUID(),
          slug,
          title: "Política sintética " + slug,
          content: "Texto sintético de aceptación, no aprobado para uso comercial.",
          publish: true,
          operationId: randomUUID(),
        });
      }
      await post("/api/admin/commerce/configuration", {
        name: "Zuma sintético",
        whatsapp: "",
        contactEmail: "",
        city: "Entorno sintético",
        checkoutEnabled: true,
        announcement: "No realizar compras reales",
        heroTitle: "Aceptación sintética",
        heroText: "",
      });
      phase = "browser_purchase";
      await t.test(
        "Ingreso: una cabecera de IP falsificada no cambia el límite del cliente",
        async () => {
          const response = await fetch(origin + "/api/shop/cart", {
            method: "POST",
            headers: {
              origin,
              "content-type": "application/json",
              "x-vercel-forwarded-for": "203.0.113.9",
            },
            body: JSON.stringify([{ variantId, quantity: 1 }]),
            signal: AbortSignal.timeout(30000),
          });
          assert.equal(response.status, 200);
          const subject = createHmac("sha256", process.env.ZUMA_DEV_AUTH_SECRET)
            .update("checkout-ip:127.0.0.1")
            .digest("hex");
          assert.equal(
            (
              await f.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.checkout_rate_limits WHERE subject_sha256<>$1",
                [subject],
              )
            ).rows[0].count,
            0,
          );
        },
      );
      let orderId;
      await t.test(
        "Navegador móvil real: catálogo, carrito persistente, checkout y constancia",
        async () => {
          browser = await launchBrowser(origin);
          try {
            await browser.navigate("/producto/producto-sintetico-lanzamiento");
            await browser.wait(
              "!![...document.querySelectorAll('button')].find(b=>b.textContent.includes('Añadir al carrito')&&!b.disabled)",
              "buy_ready",
            );
            assert.equal(
              await browser.evaluate(
                "document.body.textContent.includes('4321')||document.body.textContent.includes('43,21')",
              ),
              false,
            );
            await browser.evaluate(
              "[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Añadir al carrito')).click()",
            );
            await browser.wait(
              "document.body.textContent.includes('Añadido a tu carrito')",
              "cart_added",
            );
            await browser.navigate("/carrito");
            await browser.wait("!!document.querySelector('.shop-cart-line')", "cart_resolved");
            await browser.navigate("/carrito");
            await browser.wait("!!document.querySelector('.shop-cart-line')", "cart_persisted");
            await browser.navigate("/checkout");
            await browser.wait(
              "!!document.querySelector('input[name=name]')&&!![...document.querySelectorAll('button')].find(b=>b.textContent.includes('Registrar mi solicitud')&&!b.disabled)",
              "checkout_ready",
            );
            await browser.evaluate(`(() => {
        document.querySelector('input[name=name]').value='Compradora sintética';
        document.querySelector('input[name=phone]').value='59170000000';
        document.querySelector('input[name=acceptPolicies]').click();
        const button=[...document.querySelectorAll('button')].find(b=>b.textContent.includes('Registrar mi solicitud'));
        button.click(); button.click();
      })()`);
            await browser.wait(
              "location.pathname==='/pedido'&&document.body.textContent.includes('SOLICITUD REGISTRADA')",
              "receipt_registered",
            );
            const orders = (
              await f.adminQuery(
                "SELECT id,status,total_cents::text AS total FROM zuma.shop_orders",
              )
            ).rows;
            assert.equal(orders.length, 1);
            assert.equal(orders[0].status, "pending");
            assert.equal(orders[0].total, "12500");
            orderId = orders[0].id;
            assert.equal(
              await browser.evaluate(
                "document.querySelector('.shop-cart-link').textContent.includes('0')",
              ),
              true,
            );
            assert.equal(
              await browser.evaluate("!!document.querySelector('a[href^=\"https://wa.me/\"]')"),
              false,
              "No se inventa WhatsApp",
            );
            assert.equal(
              await browser.evaluate("document.documentElement.scrollWidth<=innerWidth"),
              true,
            );
            await browser.navigate("/pedido");
            await browser.wait("document.body.textContent.includes('SOLICITUD REGISTRADA')");
            assert.equal(
              (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.shop_orders")).rows[0]
                .count,
              1,
            );
          } catch (error) {
            console.log("LAUNCH_BROWSER_DIAGNOSTIC:" + JSON.stringify(await browser.diagnose()));
            throw error;
          }
        },
      );
      phase = "order_administration";
      await t.test(
        "HTTP real: panel, pago manual idempotente, reserva y despacho sin doble descuento",
        async () => {
          assert(orderId, "browser_order_not_registered");
          const detail = await request("/admin/pedidos/" + orderId);
          assert.equal(detail.status, 200);
          assert((await detail.text()).includes("Compradora sintética"));
          assert.equal(
            (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.manual_payments")).rows[0]
              .count,
            0,
          );
          const confirm = {
            operationId: randomUUID(),
            orderId,
            action: "confirm",
            note: "Confirmación sintética",
          };
          await post("/api/admin/commerce/order", confirm);
          await post("/api/admin/commerce/order", confirm);
          const balance = () =>
            f
              .adminQuery(
                "SELECT physical,reserved FROM zuma.inventory_balances WHERE variant_id=$1",
                [variantId],
              )
              .then((r) => r.rows[0]);
          assert.deepEqual(await balance(), { physical: 2, reserved: 1 });
          const payment = {
            operationId: randomUUID(),
            orderId,
            methodId: paymentId,
            amountCents: "12500",
            reference: "Aceptación sin cobro real",
          };
          await post("/api/admin/commerce/payment-confirmation", payment);
          await post("/api/admin/commerce/payment-confirmation", payment);
          assert.equal(
            (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.manual_payments")).rows[0]
              .count,
            1,
          );
          const dispatch = {
            operationId: randomUUID(),
            orderId,
            action: "dispatch",
            note: "Despacho ficticio",
          };
          await post("/api/admin/commerce/order", dispatch);
          await post("/api/admin/commerce/order", dispatch);
          assert.deepEqual(await balance(), { physical: 1, reserved: 0 });
          const negative = await request("/api/admin/commerce/inventory", {
            operationId: randomUUID(),
            variantId,
            kind: "exit",
            quantity: 2,
            minimum: 0,
            reason: "No debe permitir negativo",
          });
          assert.equal(negative.status, 409);
          assert.deepEqual(await balance(), { physical: 1, reserved: 0 });
        },
      );
      phase = "logout";
      await t.test(
        "HTTP real: logout elimina la sesión y bloquea reutilizar su cookie",
        async () => {
          assert.equal((await post("/api/auth/sign-out", {})).revoked, true);
          assert.equal(
            (await f.adminQuery("SELECT count(*)::int AS count FROM zuma.admin_auth_session"))
              .rows[0].count,
            0,
          );
          assert.equal((await request("/api/admin/commerce/order", {})).status, 401);
        },
      );
      await f.verifyOriginal();
    } catch {
      assert.fail("launch_acceptance_failed:" + phase);
    } finally {
      await browser?.close();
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
      assert.equal(cleanupFailed, false, "launch_cleanup_incomplete_ledger_preserved");
      t.diagnostic("launch_owned_remote_resources_removed");
    }
  },
);
