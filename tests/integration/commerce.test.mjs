import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { commerceFixture, commerceIntegrationSkip } from "./commerce-fixture.mjs";
import { CatalogRepository } from "../../src/repositories/catalog.ts";
import { CommerceRepository } from "../../src/repositories/commerce.ts";
import { ProductCreationRepository } from "../../src/repositories/product-creation.ts";
import { ProductCreation } from "../../src/services/administration/product-creation.ts";
import { ProductPhotos } from "../../src/services/administration/product-photos.ts";
import { ProductPhotoRepository } from "../../src/repositories/product-photos.ts";
import { handleAdministrativeAuth } from "../../src/services/auth/http.ts";
import { loadProductStorage } from "../../src/lib/product-storage.ts";
import { readDevelopmentFile } from "../../src/lib/development-files.ts";
import { productStorageConfiguration } from "../../src/config/product-storage.ts";
import { photoUrl, PHOTO_BASE, PHOTO_BUCKET } from "../../src/schemas/product-photos.ts";
import { requireAdministrator } from "../../src/services/auth/authorization.ts";
import { verifyCommerceStructure } from "../../scripts/db/commerce-contract.mjs";
import { normalizePhoto } from "../../src/services/administration/photo-content.ts";

test(
  "Aceptación remota aislada: autenticación, fotografías, catálogo, pedidos, pago e inventario",
  { skip: commerceIntegrationSkip, timeout: 300000 },
  async (t) => {
    const root = fileURLToPath(new URL("../../", import.meta.url));
    let fixture,
      storage,
      objectKey,
      objectMetadata,
      ownsObject = false,
      photoDeleted = false;
    try {
      fixture = await commerceFixture();
      const cookies = await fixture.login(),
        access = fixture.access(cookies),
        commerce = new CommerceRepository(fixture.pool),
        catalog = new CatalogRepository(fixture.pool, undefined, true);
      const verified = await verifyCommerceStructure(async (sql, values) => {
        const result = await fixture.adminQuery(
          sql.replace(/'zuma'/g, "'" + fixture.namespace + "'"),
          values?.map((v) =>
            typeof v === "string" && v.startsWith("zuma.") ? fixture.namespace + v.slice(4) : v,
          ),
        );
        return {
          ...result,
          rows: result.rows.map((row) => ({
            ...row,
            ...(typeof row.definition === "string"
              ? { definition: row.definition.replaceAll(fixture.namespace + ".", "zuma.") }
              : {}),
          })),
        };
      });
      await t.test(
        "Migración comercial: estructuras y permisos por columna verificados en PostgreSQL",
        () => {
          assert.equal(verified.tables, 13);
          assert.equal(verified.foreignKeys, 16);
          assert.equal(verified.columnPrivilegesVerified, true);
        },
      );
      await t.test("Better Auth real: sesión autorizada y registro público bloqueado", async () => {
        await requireAdministrator(access);
        const response = await handleAdministrativeAuth(
          fixture.request("sign-up/email", {}),
          "sign-up/email",
          fixture.dependencies,
        );
        assert.equal(response.status, 404);
        await assert.rejects(requireAdministrator(fixture.access(new Headers())));
      });
      await t.test(
        "Límite PostgreSQL real: las solicitudes rechazadas no recuperan presupuesto",
        async () => {
          let verified = false;
          for (let round = 0; round < 2 && !verified; round++) {
            const subject = randomBytes(32).toString("hex");
            for (let n = 0; n < 10; n++) {
              await commerce.rateLimit(subject, "checkout");
            }
            let rejected = false;
            try {
              await commerce.rateLimit(subject, "checkout");
            } catch (error) {
              assert.equal(error.reason, "limit");
              rejected = true;
            }
            const windows = (
              await fixture.adminQuery(
                "SELECT hits FROM zuma.checkout_rate_limits WHERE subject_sha256=$1",
                [subject],
              )
            ).rows;
            if (windows.length === 1) {
              assert.equal(rejected, true);
              assert.equal(windows[0].hits, 11);
              verified = true;
            }
          }
          assert.equal(verified, true, "No se obtuvo una ventana estable para verificar el límite");
        },
      );
      const values = parseEnv(await readDevelopmentFile(root, ".env.zuma-storage.local", 16384)),
        configuration = productStorageConfiguration(values);
      const bucket = await fetch(`${PHOTO_BASE}/bucket/${PHOTO_BUCKET}`, {
        headers: { apikey: configuration.key },
        redirect: "error",
        signal: AbortSignal.timeout(15000),
      });
      assert.equal(bucket.status, 200, "authorized_bucket_unavailable");
      const metadata = await bucket.json();
      assert.equal(metadata.public, true);
      assert.equal(metadata.file_size_limit, 5000000);
      assert.deepEqual(metadata.allowed_mime_types, ["image/webp"]);
      storage = await loadProductStorage(root);
      const checkedStorage = Object.fromEntries(
        Object.entries(storage).map(([name, work]) => [
          name,
          async (...args) => {
            const open = (
              await fixture.adminQuery(
                "SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name='zuma_commerce_acceptance_runtime' AND state='idle in transaction'",
              )
            ).rows[0].count;
            assert.equal(open, 0, "storage_io_with_open_transaction");
            return work(...args);
          },
        ]),
      );
      const brand = await catalog.brands.create({
        name: "Marca de aceptación sintética",
        slug: "marca-aceptacion",
      });
      const category = await catalog.categories.create({
        name: "Categoría de aceptación sintética",
        slug: "categoria-aceptacion",
      });
      const creation = new ProductCreation(
        new ProductCreationRepository(fixture.pool),
        async () => checkedStorage,
      );
      const photoId = randomUUID(),
        operationId = randomUUID(),
        source = await sharp({
          create: { width: 64, height: 64, channels: 3, background: { r: 240, g: 210, b: 220 } },
        })
          .png()
          .toBuffer();
      const request = {
        operationId,
        product: {
          name: "Producto sintético de aceptación",
          slug: "producto-sintetico-aceptacion",
          description: "Solo pruebas, no comercial",
          brandId: brand.id,
          categoryId: category.id,
          status: "published",
          isFeatured: true,
        },
        variants: [
          {
            sku: "ACCEPTANCE-001",
            label: "Presentación sintética",
            acquisitionCostCents: "7000",
            regularPriceCents: "10000",
            availabilityMode: "stock",
            isActive: true,
          },
        ],
        photos: [
          {
            id: photoId,
            sha256: createHash("sha256").update(source).digest("hex"),
            bytes: source.length,
            mime: "image/png",
            alt: "Imagen sintética de aceptación",
          },
        ],
      };
      const started = await creation.start(access, request);
      objectKey = `products/${started.productId}/${photoId}.webp`;
      const expected = await normalizePhoto(source, "image/png");
      objectMetadata = { sha256: expected.sha256, bytes: expected.bytes };
      expected.data.fill(0);
      assert.equal(
        await storage.verifyIfPresent(objectKey, "0".repeat(64), 1),
        false,
        "synthetic_object_key_already_exists",
      );
      ownsObject = true;
      await fixture.registerObject(objectKey, objectMetadata);
      await t.test(
        "Crear con fotografía: borrador hasta completar galería y publicación idempotente",
        async () => {
          assert.equal(
            (
              await fixture.adminQuery("SELECT status FROM zuma.products WHERE id=$1", [
                started.productId,
              ])
            ).rows[0].status,
            "draft",
          );
          await creation.upload(access, operationId, photoId, source, "image/png");
          await creation.finish(access, operationId);
          await creation.finish(access, operationId);
          const publicImage = await fetch(photoUrl(objectKey), {
            signal: AbortSignal.timeout(15000),
          });
          assert.equal(publicImage.status, 200);
          assert.equal(publicImage.headers.get("content-type"), "image/webp");
          await publicImage.body.cancel();
          assert.equal(
            (await fixture.adminQuery("SELECT count(*)::int AS count FROM zuma.products")).rows[0]
              .count,
            1,
          );
          const result = await commerce.catalog();
          assert.equal(result.products.length, 1);
          assert.equal(JSON.stringify(result).includes("acquisitionCost"), false);
          assert.equal(JSON.stringify(result).includes("7000"), false);
        },
      );
      const variant = (
        await fixture.adminQuery("SELECT id FROM zuma.product_variants WHERE product_id=$1", [
          started.productId,
        ])
      ).rows[0].id;
      await commerce.adjustInventory(access, {
        operationId: randomUUID(),
        variantId: variant,
        kind: "entry",
        quantity: 1,
        minimum: 1,
        reason: "Entrada sintética de aceptación",
      });
      const delivery = {
        id: randomUUID(),
        name: "Recojo sintético",
        kind: "pickup",
        instructions: "No es un punto de venta real",
        feeCents: "0",
        isActive: true,
      };
      const payment = {
        id: randomUUID(),
        name: "Efectivo sintético",
        kind: "cash",
        instructions: "No realizar cobros",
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
          slug,
          title: "Política sintética " + slug,
          content:
            "Documento sintético exclusivo de pruebas. No constituye una política comercial aprobada.",
          publish: true,
          operationId: randomUUID(),
        });
      }
      await commerce.saveSettings(access, "configuration", {
        name: "Zuma sintético",
        whatsapp: "",
        contactEmail: "",
        city: "Entorno sintético",
        checkoutEnabled: true,
        announcement: "Solo ensayos",
        heroTitle: "Catálogo sintético",
        heroText: "",
      });
      const line = { variantId: variant, quantity: 1 },
        quote = await commerce.quote({
          lines: [line],
          deliveryId: delivery.id,
          paymentId: payment.id,
        });
      const checkout = () => ({
        operationId: randomUUID(),
        receiptKey: randomBytes(32).toString("hex"),
        quoteSha256: quote.sha256,
        lines: [line],
        deliveryId: delivery.id,
        paymentId: payment.id,
        customer: {
          name: "Cliente sintético",
          phone: "59170000000",
          email: "",
          address: "",
          city: "",
          notes: "No entregar mercadería",
        },
        acceptPolicies: true,
        promotionalConsent: false,
      });
      const first = checkout(),
        second = checkout();
      let one, two;
      await t.test(
        "Checkout: doble envío recupera un pedido, conserva históricos y no reserva",
        async () => {
          const [registered, retried, other] = await Promise.all([
            commerce.checkout(first),
            commerce.checkout(first),
            commerce.checkout(second),
          ]);
          one = registered;
          two = other;
          assert.equal(retried.id, one.id);
          assert.equal((await commerce.checkout(first)).id, one.id);
          assert.equal((await commerce.receipt(first.operationId, first.receiptKey)).id, one.id);
          await assert.rejects(
            commerce.checkout({
              ...first,
              customer: { ...first.customer, name: "Otro cliente sintético" },
            }),
          );
          assert.equal((await commerce.inventory())[0].reserved, 0);
          assert.equal((await commerce.order(one.id)).paidCents, "0");
          assert.equal((await commerce.notificationStatus(one.id)).state, "failed");
          assert.equal((await commerce.notificationStatus(one.id)).lastError, "provider_missing");
          await assert.rejects(
            commerce.receipt(first.operationId, randomBytes(32).toString("hex")),
          );
        },
      );
      let winner, loser;
      await t.test(
        "Concurrencia PostgreSQL real: dos confirmaciones por la última unidad",
        async () => {
          const results = await Promise.allSettled(
            [one, two].map((o) =>
              commerce.orderAction(access, {
                operationId: randomUUID(),
                orderId: o.id,
                action: "confirm",
                note: "Confirmación sintética",
              }),
            ),
          );
          assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
          assert.equal(results.filter((r) => r.status === "rejected").length, 1);
          winner = [one, two][results.findIndex((r) => r.status === "fulfilled")];
          loser = [one, two][results.findIndex((r) => r.status === "rejected")];
          assert.equal((await commerce.inventory())[0].reserved, 1);
          assert.equal((await commerce.order(loser.id)).status, "pending");
        },
      );
      await t.test(
        "Pagos, cancelación, recuperación de reserva y despacho sin doble descuento",
        async () => {
          const pay = {
            operationId: randomUUID(),
            orderId: winner.id,
            methodId: payment.id,
            amountCents: "10000",
            reference: "Comprobante sintético, sin cobro",
          };
          await commerce.confirmPayment(access, pay);
          await commerce.confirmPayment(access, pay);
          assert.equal((await commerce.order(winner.id)).payments.length, 1);
          await assert.rejects(
            commerce.confirmPayment(access, {
              ...pay,
              operationId: randomUUID(),
              amountCents: "1",
            }),
          );
          await commerce.orderAction(access, {
            operationId: randomUUID(),
            orderId: winner.id,
            action: "cancel",
            note: "Cancelación sintética",
          });
          assert.equal((await commerce.inventory())[0].reserved, 0);
          await commerce.orderAction(access, {
            operationId: randomUUID(),
            orderId: loser.id,
            action: "confirm",
            note: "Confirmación tras liberar reserva",
          });
          const dispatch = {
            operationId: randomUUID(),
            orderId: loser.id,
            action: "dispatch",
            note: "Salida exclusivamente sintética",
          };
          await commerce.orderAction(access, dispatch);
          await commerce.orderAction(access, dispatch);
          const balance = (await commerce.inventory())[0];
          assert.equal(balance.physical, 0);
          assert.equal(balance.reserved, 0);
          await assert.rejects(
            commerce.adjustInventory(access, {
              operationId: randomUUID(),
              variantId: variant,
              kind: "exit",
              quantity: 1,
              minimum: 0,
              reason: "Salida no permitida",
            }),
          );
          assert.equal((await commerce.inventory())[0].physical, 0);
        },
      );
      await t.test(
        "Permisos efectivos y rollback no permiten alterar identificadores o borrar asientos",
        async () => {
          const client = await fixture.pool.connect();
          try {
            for (const sql of [
              "DELETE FROM zuma.inventory_movements",
              "UPDATE zuma.shop_orders SET receipt_sha256=receipt_sha256",
            ]) {
              await client.query("BEGIN");
              await assert.rejects(client.query(sql));
              await client.query("ROLLBACK");
            }
          } finally {
            client.release();
          }
        },
      );
      await t.test(
        "Eliminación real de fotografía verifica ausencia y completa estado deleting",
        async () => {
          await assert.rejects(
            new ProductPhotos(
              new ProductPhotoRepository(fixture.pool, true),
              checkedStorage,
            ).remove(access, started.productId, photoId),
            (error) => error.code === "publication_invalid",
          );
          await catalog.deactivateProduct(started.productId);
          await storage.verify(objectKey, objectMetadata.sha256, objectMetadata.bytes);
          await new ProductPhotos(
            new ProductPhotoRepository(fixture.pool, true),
            checkedStorage,
          ).remove(access, started.productId, photoId);
          photoDeleted = true;
          assert.equal(
            (await fixture.adminQuery("SELECT count(*)::int AS count FROM zuma.product_photos"))
              .rows[0].count,
            0,
          );
          assert.equal(await storage.verifyIfPresent(objectKey, "0".repeat(64), 1), false);
          await fixture.objectRemoved(objectKey);
        },
      );
      await t.test(
        "Logout real: sesión eliminada y autorización rechazada con la cookie anterior",
        async () => {
          const response = await handleAdministrativeAuth(
            fixture.request("sign-out", {}, Object.fromEntries(cookies)),
            "sign-out",
            fixture.dependencies,
          );
          assert.equal(response.status, 200);
          assert.equal(
            (await fixture.adminQuery("SELECT count(*)::int AS count FROM zuma.admin_auth_session"))
              .rows[0].count,
            0,
          );
          await assert.rejects(requireAdministrator(access));
        },
      );
      await t.test(
        "Expiración real: una cookie anterior no autoriza una sesión vencida",
        async () => {
          const expired = await fixture.login();
          await fixture.adminQuery(
            "UPDATE zuma.admin_auth_session SET created_at=now()-interval '1 hour',expires_at=now()-interval '1 minute' WHERE user_id=$1",
            [fixture.adminId],
          );
          await assert.rejects(requireAdministrator(fixture.access(expired)));
        },
      );
      await t.test(
        "Revocación real de todas las sesiones, sin confiar solo en HTTP 200",
        async () => {
          const first = await fixture.login(),
            second = await fixture.login();
          const response = await handleAdministrativeAuth(
            fixture.request("revoke-all", {}, Object.fromEntries(first)),
            "revoke-all",
            fixture.dependencies,
          );
          assert.equal(response.status, 200);
          assert.equal(
            (await fixture.adminQuery("SELECT count(*)::int AS count FROM zuma.admin_auth_session"))
              .rows[0].count,
            0,
          );
          await assert.rejects(requireAdministrator(fixture.access(first)));
          await assert.rejects(requireAdministrator(fixture.access(second)));
        },
      );
      await fixture.verifyOriginal();
    } finally {
      let cleanupFailed = false;
      try {
        if (objectKey && storage && ownsObject && !photoDeleted) {
          if (
            await storage.verifyIfPresent(objectKey, objectMetadata.sha256, objectMetadata.bytes)
          ) {
            await storage.remove(objectKey);
          }
          photoDeleted = true;
          await fixture.objectRemoved(objectKey);
        }
      } catch {
        cleanupFailed = true;
      }
      if (fixture) {
        try {
          await fixture.verifyOriginal();
        } finally {
          await fixture.close(cleanupFailed);
        }
        if (!cleanupFailed) {
          await fixture.verifyRemoved();
          t.diagnostic(
            "Recursos sintéticos eliminados y catálogo e identidad originales intactos; conexiones cerradas",
          );
        }
      }
      assert.equal(cleanupFailed, false, "cleanup_incomplete_preserved_recovery_ledger");
    }
  },
);
