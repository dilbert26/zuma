import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { commerceFixture, commerceIntegrationSkip } from "./commerce-fixture.mjs";
import {
  reviewedUpdateMigration,
  verifyUpdateStructure,
} from "../../scripts/catalog/commercial-update-contract.mjs";
import {
  CatalogApprovalRepository,
  readCatalogReviewRecords,
} from "../../src/repositories/catalog-approval.ts";
import { CatalogUpdatePlanRepository } from "../../src/repositories/catalog-update-plan.ts";
import { CatalogCommercialUpdateRepository } from "../../src/repositories/catalog-commercial-update.ts";
import { CatalogRepository } from "../../src/repositories/catalog.ts";
import { reviewRecord } from "../../src/services/catalog/commercial-review.ts";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import { decodeApprovalCsv, encodeApprovalCsv } from "../../src/services/catalog/approval-sheet.ts";
import { PHOTO_BASE, PHOTO_BUCKET } from "../../src/schemas/product-photos.ts";
import { PROVISIONAL_PLACEHOLDER_KEY } from "../../src/config/provisional-catalog.ts";

const skip =
  commerceIntegrationSkip ||
  (process.env.ZUMA_RUN_CATALOG_UPDATES_INTEGRATION !== "emdbwbiybqbotwdtlula"
    ? "Requiere autorización de aceptación sintética en desarrollo"
    : false);
test(
  "Actualizaciones comerciales reales en namespace sintético, sin fotografías obligatorias",
  { skip, timeout: 600000 },
  async (t) => {
    let fixture;
    const errors = [];
    const keys = ["NODE_ENV", "ZUMA_ENVIRONMENT", "ZUMA_DEV_PROJECT_REF", "VERCEL"],
      previous = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      const updateSource = await reviewedUpdateMigration();
      fixture = await commerceFixture({
        extended: true,
        communications: true,
        onDatabaseError: (code) => errors.push(code),
      });
      for (const file of ["0008_catalog_sources.sql", "0009_catalog_commercial_approvals.sql"]) {
        await fixture.adminQuery(
          await readFile(new URL("../../src/db/migrations/" + file, import.meta.url), "utf8"),
        );
      }
      await fixture.adminQuery(updateSource);
      await verifyUpdateStructure(
        { query: (sql, values) => fixture.adminQuery(sql, values) },
        fixture.namespace,
      );
      Object.assign(process.env, {
        NODE_ENV: "development",
        ZUMA_ENVIRONMENT: "development",
        ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
      });
      delete process.env.VERCEL;
      const brand = randomUUID(),
        category = randomUUID(),
        importId = randomUUID(),
        hash = "c".repeat(64);
      await fixture.adminQuery(
        "INSERT INTO zuma.brands(id,name,slug,is_active) VALUES($1,'Marca sintética','synthetic-brand',true)",
        [brand],
      );
      await fixture.adminQuery(
        "INSERT INTO zuma.categories(id,name,slug,is_active) VALUES($1,'Categoría sintética','synthetic-category',true)",
        [category],
      );
      await fixture.adminQuery(
        "INSERT INTO zuma.catalog_import_batches(id,manifest_sha256,campaign,project_ref,operator_id,documents,rights_confirmed) VALUES($1,$2,'2026-18','emdbwbiybqbotwdtlula',$3,$4,true)",
        [
          importId,
          hash,
          fixture.adminId,
          JSON.stringify([{ synthetic: true }, { synthetic: true }, { synthetic: true }]),
        ],
      );
      const headers = await fixture.login(),
        access = fixture.access(headers),
        plans = new CatalogUpdatePlanRepository(fixture.pool),
        updates = new CatalogCommercialUpdateRepository(fixture.pool);
      const sourceProducts = [];
      for (let i = 0; i < 3; i++) {
        const id = randomUUID(),
          productId = randomUUID(),
          code = String(98000 + i);
        const evidence = {
          brand: "esika",
          code,
          name: "PRUEBA AISLADA 0010 · " + i,
          category: "perfumes",
          description: "Solo aceptación sintética; no utilizar comercialmente",
          specifications: {
            kind: "individual",
            saleUnit: "unit",
            netContent: { value: "50", unit: "ml" },
            additionalDeclaredContents: [],
            pieces: null,
            dimensions: null,
            presentation: "50 ml",
            variant: null,
            family: null,
            subcategory: null,
            material: null,
            components: [],
          },
          prices: [
            {
              currency: "BOB",
              regularCents: null,
              campaignCents: null,
              kind: "not_shown",
              basis: "unspecified",
              minimumQuantity: null,
              conditions: "Sin precios históricos sintéticos",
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
            notes: "Fuente exclusivamente sintética",
          },
          photo: null,
        };
        const placeholder = `${PHOTO_BASE}/object/public/${PHOTO_BUCKET}/${PROVISIONAL_PLACEHOLDER_KEY}`;
        await fixture.adminQuery(
          "INSERT INTO zuma.products(id,brand_id,category_id,name,slug,description,status,is_featured,primary_image_url,primary_image_alt) VALUES($1,$2,$3,$4,$5,$6,'draft',false,$7,$8)",
          [
            productId,
            brand,
            category,
            evidence.name,
            "test-" + id,
            evidence.description,
            i === 1 ? null : placeholder,
            i === 1 ? null : "IMAGEN PROVISIONAL · No representa el artículo real",
          ],
        );
        await fixture.adminQuery(
          "INSERT INTO zuma.catalog_source_items(id,batch_id,identity_sha256,request_sha256,brand,commercial_code,product_id,sale_unit,net_quantity,net_unit,specifications,evidence,state) VALUES($1,$2,$3,$4,'esika',$5,$6,'unit',50,'ml',$7,$8,'imported')",
          [
            id,
            importId,
            digest({ id }),
            digest(evidence),
            code,
            productId,
            JSON.stringify(evidence.specifications),
            JSON.stringify(evidence),
          ],
        );
        const c = await fixture.pool.connect();
        let row;
        try {
          row = reviewRecord((await readCatalogReviewRecords(c, true, id))[0]);
        } finally {
          c.release();
        }
        const decision = {
          operationId: randomUUID(),
          sourceId: id,
          commercialCode: code,
          brand: "esika",
          revision: row.revision,
          variant: {
            sku: "ZUMA-TEST-ACCEPTANCE-" + code,
            label: row.proposedLabel,
            acquisitionCostCents: "1000",
            regularPriceCents: "2000",
            availabilityMode: "stock",
            isActive: true,
          },
          stock: 4,
          identityConfirmed: true,
          photoApproved: false,
          activateTaxonomies: false,
          publish: i < 2,
        };
        const result = await new CatalogApprovalRepository(fixture.pool).approve(access, {
          rows: [decision],
        });
        assert.equal(result.rows[0].state, "approved");
        sourceProducts.push({ id, productId, sku: decision.variant.sku });
      }
      const original = await fixture.adminQuery(
        "SELECT v.id,v.sku,v.regular_price_cents::text AS price,v.acquisition_cost_cents::text AS cost,i.physical,i.reserved,p.primary_image_url FROM zuma.product_variants v JOIN zuma.inventory_balances i ON i.variant_id=v.id JOIN zuma.products p ON p.id=v.product_id ORDER BY v.sku",
      );
      async function csv(indices = [0, 1], price = "35.01", stock = "6") {
        const matrix = decodeApprovalCsv(await plans.template(access, {}));
        for (const cells of matrix.slice(1)) {
          if (indices.some((i) => sourceProducts[i].sku === cells[2])) {
            Object.assign(cells, {
              0: "SI",
              11: price,
              12: "15.00",
              13: stock,
              14: "COMERCIAL",
              15: "Aprobación exclusivamente sintética, sin datos del negocio",
            });
          }
        }
        return encodeApprovalCsv(matrix);
      }
      async function confirm(text) {
        const preview = await plans.preview(access, { text });
        assert.equal(preview.errors.length, 0);
        assert.equal(preview.blockers.length, 0);
        assert.equal(preview.photoConfirmationRequired, false);
        const input = {
          text,
          batchId: randomUUID(),
          expectedSha256: preview.planSha256,
          confirm: true,
          valuesConfirmed: true,
          identityConfirmed: true,
          photoConfirmed: false,
        };
        const receipt = await updates.confirm(access, input);
        return {
          receipt,
          input,
          apply: { batchId: receipt.batchId, expectedSha256: receipt.planSha256, apply: true },
        };
      }
      let first;
      await t.test(
        "revisión y confirmación durable sin cambios de precio ni requisito de foto",
        async () => {
          first = await confirm(await csv());
          assert.equal(first.receipt.applied, false);
          assert(
            first.receipt.rows.every(
              (r) => r.proof.photoId === null && r.proof.photoSha256 === null,
            ),
          );
          const after = await fixture.adminQuery(
            "SELECT v.id,v.sku,v.regular_price_cents::text AS price,v.acquisition_cost_cents::text AS cost,i.physical,i.reserved,p.primary_image_url FROM zuma.product_variants v JOIN zuma.inventory_balances i ON i.variant_id=v.id JOIN zuma.products p ON p.id=v.product_id ORDER BY v.sku",
          );
          assert.deepEqual(after.rows, original.rows);
        },
      );
      await t.test(
        "aplicación real atómica, idempotencia, historial y producto ajeno intacto",
        async () => {
          const result = await updates.apply(access, first.apply);
          assert.equal(result.applied, true);
          assert.equal(result.history.length, 2);
          assert(result.history.every((r) => r.after_data.dataState === "COMERCIAL_DEFINITIVO"));
          assert.equal((await updates.apply(access, first.apply)).reused, true);
          assert.equal((await updates.confirm(access, first.input)).applied, true);
          const rows = (
            await fixture.adminQuery(
              "SELECT v.sku,v.regular_price_cents::text AS price,v.acquisition_cost_cents::text AS cost,i.physical,i.reserved,p.primary_image_url FROM zuma.product_variants v JOIN zuma.inventory_balances i ON i.variant_id=v.id JOIN zuma.products p ON p.id=v.product_id ORDER BY v.sku",
            )
          ).rows;
          assert.equal(rows[0].price, "3501");
          assert.equal(rows[0].cost, "1500");
          assert.equal(rows[0].physical, 6);
          assert.equal(rows[0].reserved, 0);
          assert.equal(rows[2].price, original.rows[2].price);
          assert.equal(rows[2].physical, original.rows[2].physical);
          assert.equal(rows[0].primary_image_url, original.rows[0].primary_image_url);
          assert.equal(
            rows[1].primary_image_url,
            `${PHOTO_BASE}/object/public/${PHOTO_BUCKET}/${PROVISIONAL_PLACEHOLDER_KEY}`,
          );
          for (const p of sourceProducts.slice(0, 2)) {
            const product = await new CatalogRepository(fixture.pool).getPublicProduct(p.productId);
            assert(product);
            assert.equal(product.primaryImage.url, rows[0].primary_image_url);
            assert.equal(JSON.stringify(product).includes("acquisitionCost"), false);
          }
          assert.equal(
            (
              await fixture.adminQuery(
                "SELECT count(*)::int AS n FROM zuma.catalog_variant_updates",
              )
            ).rows[0].n,
            2,
          );
          const listing = await new CatalogApprovalRepository(fixture.pool).list(access, {
            photo: "all",
          });
          assert.equal(listing.items.filter((r) => r.commercialDefinitive).length, 2);
        },
      );
      await t.test(
        "revisión obsoleta revierte el lote y conserva la modificación sintética concurrente",
        async () => {
          const next = await confirm(await csv([0, 2], "36.00", "7"));
          const before = (
            await fixture.adminQuery(
              "SELECT id,regular_price_cents::text AS price FROM zuma.product_variants ORDER BY id",
            )
          ).rows;
          await fixture.adminQuery(
            "UPDATE zuma.inventory_balances SET physical=physical+1 WHERE variant_id=(SELECT id FROM zuma.product_variants WHERE sku=$1)",
            [sourceProducts[2].sku],
          );
          await assert.rejects(() => updates.apply(access, next.apply));
          assert.deepEqual(
            (
              await fixture.adminQuery(
                "SELECT id,regular_price_cents::text AS price FROM zuma.product_variants ORDER BY id",
              )
            ).rows,
            before,
          );
          assert.equal(
            (
              await updates.status(access, {
                batchId: next.receipt.batchId,
                expectedSha256: next.receipt.planSha256,
              })
            ).applied,
            false,
          );
        },
      );
      await t.test("dos aplicaciones concurrentes no duplican stock ni movimientos", async () => {
        const next = await confirm(await csv([2], "37.00", "8"));
        const results = await Promise.allSettled([
          updates.apply(access, next.apply),
          updates.apply(access, next.apply),
        ]);
        assert(results.some((r) => r.status === "fulfilled" && r.value.applied));
        assert.equal((await updates.apply(access, next.apply)).reused, true);
        assert.equal(
          (
            await fixture.adminQuery(
              "SELECT count(*)::int AS n FROM zuma.catalog_variant_updates WHERE batch_id=$1",
              [next.receipt.batchId],
            )
          ).rows[0].n,
          1,
        );
      });
      await t.test(
        "respaldo, permisos y protección de existencias; datos originales conservados",
        async () => {
          assert(
            first.receipt.rows.every((r) => r.before.price === "2000" && r.before.physical === 4),
          );
          await verifyUpdateStructure(
            { query: (sql, values) => fixture.adminQuery(sql, values) },
            fixture.namespace,
          );
          await assert.rejects(() => updates.apply(fixture.access(new Headers()), first.apply));
          await fixture.verifyOriginal();
        },
      );
    } finally {
      for (const [k, v] of Object.entries(previous)) {
        if (v === undefined) {
          delete process.env[k];
        } else {
          process.env[k] = v;
        }
      }
      if (fixture) {
        await fixture.close();
        await fixture.verifyRemoved();
      }
    }
  },
);
