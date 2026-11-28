import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { commerceFixture, commerceIntegrationSkip } from "./commerce-fixture.mjs";
import {
  CatalogApprovalRepository,
  readCatalogReviewRecords,
} from "../../src/repositories/catalog-approval.ts";
import { reviewRecord } from "../../src/services/catalog/commercial-review.ts";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import {
  approvalSheetRows,
  encodeApprovalCsv,
  decodeApprovalCsv,
  parseApprovalSheet,
} from "../../src/services/catalog/approval-sheet.ts";
import { handleCatalogApproval } from "../../src/services/administration/catalog-review-http.ts";
import { approvedMigrationSource } from "../../scripts/catalog/approval-contract.mjs";
import { catalogApprovalHttpAcceptance } from "./catalog-approval-http.mjs";

const skip =
  commerceIntegrationSkip ||
  (process.env.ZUMA_RUN_CATALOG_APPROVAL_INTEGRATION !== "emdbwbiybqbotwdtlula"
    ? "Requiere autorización explícita de aceptación de catálogos en desarrollo"
    : false);

test(
  "Aprobaciones reales en PostgreSQL: esquema efímero y administrador exclusivamente sintético",
  { skip, timeout: 600000 },
  async (t) => {
    let fixture;
    try {
      await approvedMigrationSource();
      fixture = await commerceFixture({ extended: true, communications: true });
      for (const file of ["0008_catalog_sources.sql", "0009_catalog_commercial_approvals.sql"]) {
        const source = await readFile(
          new URL("../../src/db/migrations/" + file, import.meta.url),
          "utf8",
        );
        await fixture.adminQuery(source);
      }
      const batchId = randomUUID(),
        brandId = randomUUID(),
        categoryId = randomUUID(),
        manifest = createHash("sha256").update(fixture.namespace).digest("hex");
      await fixture.adminQuery(
        "INSERT INTO zuma.catalog_import_batches(id,manifest_sha256,campaign,project_ref,operator_id,documents,rights_confirmed) VALUES($1,$2,'2026-18','emdbwbiybqbotwdtlula',$3,$4,true)",
        [
          batchId,
          manifest,
          fixture.adminId,
          JSON.stringify([{ synthetic: true }, { synthetic: true }, { synthetic: true }]),
        ],
      );
      await fixture.adminQuery(
        "INSERT INTO zuma.brands(id,name,slug,is_active) VALUES($1,'Marca sintética','synthetic-brand',true)",
        [brandId],
      );
      await fixture.adminQuery(
        "INSERT INTO zuma.categories(id,name,slug,is_active) VALUES($1,'Categoría sintética','synthetic-category',true)",
        [categoryId],
      );
      let serial = 0;
      async function source() {
        const id = randomUUID(),
          productId = randomUUID(),
          code = String(90000 + ++serial),
          hash = createHash("sha256").update(id).digest("hex");
        const evidence = {
          brand: "esika",
          code,
          name: "PRUEBA AISLADA · Artículo " + serial,
          category: "perfumes",
          description: "Solo datos sintéticos de aceptación. No utilizar comercialmente",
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
              regularCents: null,
              campaignCents: null,
              kind: "not_shown",
              basis: "unspecified",
              minimumQuantity: null,
              conditions: "Fixture sin precios de revista",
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
            notes: "Metadatos sintéticos, no extraídos de productos reales",
          },
          photo: null,
        };
        await fixture.adminQuery(
          "INSERT INTO zuma.products(id,brand_id,category_id,name,slug,description,status,is_featured) VALUES($1,$2,$3,$4,$5,$6,'draft',false)",
          [productId, brandId, categoryId, evidence.name, "test-" + id, evidence.description],
        );
        await fixture.adminQuery(
          "INSERT INTO zuma.catalog_source_items(id,batch_id,identity_sha256,request_sha256,brand,commercial_code,product_id,sale_unit,net_quantity,net_unit,specifications,evidence,state) VALUES($1,$2,$3,$4,'esika',$5,$6,'unit',50,'ml',$7,$8,'imported')",
          [
            id,
            batchId,
            hash,
            digest(evidence),
            code,
            productId,
            JSON.stringify(evidence.specifications),
            JSON.stringify(evidence),
          ],
        );
        return { id, productId, code };
      }
      const first = await source(),
        store = new CatalogApprovalRepository(fixture.pool),
        cookies = await fixture.login(),
        access = fixture.access(cookies);
      async function input(row) {
        const c = await fixture.pool.connect();
        try {
          const view = reviewRecord((await readCatalogReviewRecords(c, true, row.id))[0]);
          return {
            operationId: randomUUID(),
            sourceId: row.id,
            commercialCode: row.code,
            brand: "esika",
            revision: view.revision,
            variant: {
              sku: "TEST-" + row.code,
              label: "Variante exclusivamente sintética",
              acquisitionCostCents: "2000",
              regularPriceCents: "10000",
              availabilityMode: "stock",
              isActive: true,
            },
            stock: 3,
            identityConfirmed: true,
            photoApproved: false,
            activateTaxonomies: false,
            publish: false,
          };
        } finally {
          c.release();
        }
      }
      const firstInput = await input(first);
      await t.test(
        "listado y filtros reales requieren sesión y conservan datos documentales",
        async () => {
          const result = await store.list(access, {
            brand: "esika",
            q: first.code,
            category: "Categoría sintética",
            photo: "missing",
            state: "pending",
          });
          assert.equal(result.total, 1);
          assert.equal(result.approvalEnabled, true);
          assert.equal(result.items[0].specifications.netContent.unit, "ml");
          assert.equal(result.items[0].historicalPrices[0].campaignCents, null);
          await assert.rejects(() => store.list(fixture.access(new Headers()), {}));
        },
      );
      await t.test("CSV de revisión vacío y validación real sin escrituras", async () => {
        const result = await store.list(access, { photo: "missing" }),
          matrix = approvalSheetRows(result.items);
        assert.equal(matrix[1][9], "");
        assert.equal(matrix[1][10], "");
        assert.equal(matrix[1][12], "");
        assert.deepEqual(decodeApprovalCsv(encodeApprovalCsv(matrix)), matrix);
        assert.equal(parseApprovalSheet(matrix).rows.length, 0);
        await store.preview(access, { rows: [firstInput] });
        assert.equal(
          (await fixture.adminQuery("SELECT count(*)::int AS count FROM zuma.product_variants"))
            .rows[0].count,
          0,
        );
      });
      await t.test(
        "publicación sin fotografía y ausencia de confirmación quedan bloqueadas",
        async () => {
          await assert.rejects(() =>
            store.preview(access, {
              rows: [{ ...firstInput, publish: true, photoApproved: true }],
            }),
          );
          await assert.rejects(() =>
            store.approve(access, { rows: [{ ...firstInput, identityConfirmed: false }] }),
          );
          assert.equal(
            (
              await fixture.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.catalog_commercial_approvals",
              )
            ).rows[0].count,
            0,
          );
        },
      );
      await t.test(
        "aprobación atómica crea variante, saldo, movimiento y auditoría; mantiene borrador",
        async () => {
          assert.equal(
            (await store.approve(access, { rows: [firstInput] })).rows[0].state,
            "approved",
          );
          const r = (
            await fixture.adminQuery(
              "SELECT p.status,v.regular_price_cents::text AS price,v.acquisition_cost_cents::text AS cost,b.physical,b.reserved FROM zuma.products p JOIN zuma.product_variants v ON v.product_id=p.id JOIN zuma.inventory_balances b ON b.variant_id=v.id WHERE p.id=$1",
              [first.productId],
            )
          ).rows[0];
          assert.equal(r.status, "draft");
          assert.equal(r.price, "10000");
          assert.equal(r.cost, "2000");
          assert.equal(r.physical, 3);
          assert.equal(r.reserved, 0);
          assert.equal(
            (
              await fixture.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.inventory_movements",
              )
            ).rows[0].count,
            1,
          );
          assert.equal(
            (await fixture.adminQuery("SELECT count(*)::int AS count FROM zuma.admin_audit_events"))
              .rows[0].count,
            2,
          );
          assert.equal(
            (
              await fixture.adminQuery(
                "SELECT evidence->'prices'->0->>'campaignCents' AS historical FROM zuma.catalog_source_items WHERE id=$1",
                [first.id],
              )
            ).rows[0].historical,
            null,
          );
        },
      );
      await t.test(
        "repetición exacta no duplica filas ni existencias; solicitud distinta se rechaza",
        async () => {
          assert.equal(
            (await store.approve(access, { rows: [firstInput] })).rows[0].state,
            "reused",
          );
          assert.equal(
            (await store.approve(access, { rows: [{ ...firstInput, stock: 4 }] })).rows[0].state,
            "rejected",
          );
          assert.equal(
            (
              await fixture.adminQuery(
                "SELECT count(*)::int AS count,sum(physical)::int AS stock FROM zuma.inventory_balances",
              )
            ).rows[0].stock,
            3,
          );
        },
      );
      await t.test(
        "dos transacciones PostgreSQL concurrentes confirman una sola conversión",
        async () => {
          const row = await source(),
            value = await input(row);
          const results = await Promise.all([
            store.approve(access, { rows: [value] }),
            store.approve(access, { rows: [value] }),
          ]);
          assert.equal(results.filter((r) => r.rows[0].state === "approved").length, 1);
          for (const result of results) {
            assert(
              result.rows[0].state === "approved" ||
                result.rows[0].state === "reused" ||
                (result.rows[0].state === "rejected" && result.rows[0].reason === "busy"),
            );
          }
          assert.equal((await store.approve(access, { rows: [value] })).rows[0].state, "reused");
          assert.equal(
            (
              await fixture.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.product_variants WHERE product_id=$1",
                [row.productId],
              )
            ).rows[0].count,
            1,
          );
        },
      );
      await t.test(
        "ROLLBACK real ante fallo de auditoría no deja variantes, saldos ni aprobaciones",
        async () => {
          const row = await source(),
            value = await input(row);
          const failingPool = {
            async connect() {
              const client = await fixture.pool.connect();
              return {
                query: (sql, values) =>
                  client.query(
                    sql.startsWith("INSERT INTO zuma.admin_audit_events") ? "SELECT 1/0" : sql,
                    sql.startsWith("INSERT INTO zuma.admin_audit_events") ? undefined : values,
                  ),
                release: (discard) => client.release(discard),
              };
            },
          };
          assert.equal(
            (await new CatalogApprovalRepository(failingPool).approve(access, { rows: [value] }))
              .rows[0].state,
            "uncertain",
          );
          assert.equal(
            (
              await fixture.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.product_variants WHERE product_id=$1",
                [row.productId],
              )
            ).rows[0].count,
            0,
          );
          assert.equal(
            (
              await fixture.adminQuery(
                "SELECT count(*)::int AS count FROM zuma.catalog_commercial_approvals WHERE source_id=$1",
                [row.id],
              )
            ).rows[0].count,
            0,
          );
        },
      );
      await t.test("privilegios efectivos impiden UPDATE y DELETE de aprobaciones", async () => {
        const c = await fixture.pool.connect();
        try {
          for (const sql of [
            "UPDATE zuma.catalog_commercial_approvals SET request_sha256=request_sha256",
            "DELETE FROM zuma.catalog_commercial_approvals",
          ]) {
            await assert.rejects(
              () => c.query(sql),
              (e) => e.code === "42501",
            );
          }
        } finally {
          c.release();
        }
      });
      await t.test("CSRF y errores HTTP controlados no producen escrituras", async () => {
        const request = new Request(fixture.origin + "/api/admin/importados?action=approve", {
          method: "POST",
          headers: {
            origin: "https://external.invalid",
            host: new URL(fixture.origin).host,
            "content-type": "application/json",
          },
          body: JSON.stringify({ rows: [firstInput] }),
        });
        assert.equal(
          (
            await handleCatalogApproval(request, {
              enabled: true,
              origin: fixture.origin,
              access,
              preview: store.preview.bind(store),
              approve: store.approve.bind(store),
            })
          ).status,
          403,
        );
      });
      await t.test(
        "cierre de sesión revoca realmente el acceso a revisión y aprobaciones",
        async () => {
          const response = await fixture.dependencies.handler(
            fixture.request("sign-out", {}, Object.fromEntries(cookies)),
          );
          assert.equal(response.status, 200);
          await assert.rejects(() => store.list(access, {}));
        },
      );
      await t.test("aceptación HTTP con Next y persistencia aislada", async (httpTest) =>
        catalogApprovalHttpAcceptance(fixture, source, httpTest),
      );
      await fixture.verifyOriginal();
      await fixture.close();
      await fixture.verifyRemoved();
      fixture = undefined;
    } finally {
      if (fixture) {
        await fixture.close();
        await fixture.verifyRemoved();
      }
    }
  },
);
