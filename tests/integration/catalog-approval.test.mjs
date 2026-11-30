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
import { provisionalPlan } from "../../src/services/catalog/provisional-plan.ts";
import { ProvisionalCatalogRepository } from "../../src/repositories/provisional-catalog.ts";
import {
  PROVISIONAL_PLACEHOLDER_KEY,
  PROVISIONAL_LABEL,
} from "../../src/config/provisional-catalog.ts";
import { CommerceRepository } from "../../src/repositories/commerce.ts";
import { CatalogRepository } from "../../src/repositories/catalog.ts";
import { randomBytes } from "node:crypto";
import { restoreProvisional } from "../../scripts/catalog/recover-provisional.mjs";
import { immutable, verifyTaxonomies } from "../../scripts/catalog/provisional-development.mjs";
import { PROVISIONAL_PURPOSE } from "../../src/config/provisional-catalog.ts";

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
      async function source(priceCents = null) {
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
              campaignCents: priceCents,
              kind: priceCents ? "individual" : "not_shown",
              basis: priceCents ? "per_item" : "unspecified",
              minimumQuantity: null,
              conditions: priceCents ? null : "Fixture sin precios de revista",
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
        "provisionales reales: lote atómico, reintento y exclusión de producción",
        async () => {
          const names = ["NODE_ENV", "ZUMA_ENVIRONMENT", "ZUMA_DEV_PROJECT_REF", "VERCEL"],
            before = Object.fromEntries(names.map((k) => [k, process.env[k]]));
          try {
            Object.assign(process.env, {
              NODE_ENV: "development",
              ZUMA_ENVIRONMENT: "development",
              ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
            });
            delete process.env.VERCEL;
            const row = await source("12501"),
              client = await fixture.pool.connect();
            let plan;
            try {
              plan = provisionalPlan(await readCatalogReviewRecords(client, true, row.id));
            } finally {
              client.release();
            }
            assert.equal(plan.rows[0].eligible, true);
            const provisional = new ProvisionalCatalogRepository(fixture.pool),
              placeholder = {
                url: `https://emdbwbiybqbotwdtlula.supabase.co/storage/v1/object/public/zuma-product-images/${PROVISIONAL_PLACEHOLDER_KEY}`,
                alt: "Imagen genérica · " + PROVISIONAL_LABEL,
              };
            assert.deepEqual(await provisional.seedBatch(fixture.adminId, plan.rows, placeholder), {
              created: 1,
              reused: 0,
            });
            assert.deepEqual(await provisional.seedBatch(fixture.adminId, plan.rows, placeholder), {
              created: 0,
              reused: 1,
            });
            const variant = plan.rows[0],
              inventory = (
                await fixture.adminQuery(
                  "SELECT physical,reserved FROM zuma.inventory_balances WHERE variant_id=$1",
                  [variant.variantId],
                )
              ).rows[0];
            assert.equal(inventory.physical, variant.stock);
            assert.equal(inventory.reserved, 0);
            const commerce = new CommerceRepository(fixture.pool, true),
              catalog = new CatalogRepository(fixture.pool);
            const card = await commerce.product("test-" + row.id);
            assert(card);
            assert.equal(card.variants[0].regularPriceCents, "12501");
            assert.equal(JSON.stringify(card).includes("acquisitionCostCents"), false);
            assert.equal(
              (await commerce.cart([{ variantId: variant.variantId, quantity: 1 }]))[0].canBuy,
              true,
            );
            await assert.rejects(
              catalog.updateVariant(variant.variantId, {
                sku: "COMERCIAL-SIN-MARCADOR",
                label: variant.label,
                regularPriceCents: "12501",
                acquisitionCostCents: "6251",
                availabilityMode: "stock",
                isActive: true,
              }),
              { code: "publication_invalid" },
            );
            const decision = (
              await fixture.adminQuery(
                "SELECT decision FROM zuma.catalog_commercial_approvals WHERE source_id=$1",
                [row.id],
              )
            ).rows[0].decision;
            assert.equal(decision.provisional.commercialApproval, false);
            assert.equal(decision.provisional.stockSimulated, true);
            const deliveryId = randomUUID(),
              paymentId = randomUUID();
            await commerce.saveSettings(access, "delivery", {
              id: deliveryId,
              name: "Recojo sintético",
              kind: "pickup",
              instructions: "Solo pruebas",
              feeCents: "0",
              isActive: true,
            });
            await commerce.saveSettings(access, "payment", {
              id: paymentId,
              name: "Pago sintético",
              kind: "cash",
              instructions: "Sin cobros",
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
                title: "Texto sintético",
                content: "Solo aceptación aislada; no uso comercial",
                publish: true,
                operationId: randomUUID(),
              });
            }
            await commerce.saveSettings(access, "configuration", {
              name: "Ensayo provisional",
              whatsapp: "",
              contactEmail: "",
              city: "Solo pruebas",
              checkoutEnabled: true,
              announcement: "Pruebas",
              heroTitle: "Ensayo",
              heroText: "",
            });
            const input = {
                lines: [{ variantId: variant.variantId, quantity: 1 }],
                deliveryId,
                paymentId,
              },
              quote = await commerce.quote(input),
              order = {
                ...input,
                operationId: randomUUID(),
                receiptKey: randomBytes(32).toString("hex"),
                quoteSha256: quote.sha256,
                customer: {
                  name: "Cliente sintético",
                  phone: "59170000000",
                  email: "",
                  address: "",
                  city: "",
                  notes: "No entregar",
                },
                acceptPolicies: true,
                promotionalConsent: false,
              };
            const saved = await commerce.checkout(order);
            assert.equal((await commerce.checkout(order)).id, saved.id);
            await commerce.orderAction(access, {
              operationId: randomUUID(),
              orderId: saved.id,
              action: "confirm",
              note: "Reserva sintética",
            });
            assert.equal(
              (
                await fixture.adminQuery(
                  "SELECT reserved FROM zuma.inventory_balances WHERE variant_id=$1",
                  [variant.variantId],
                )
              ).rows[0].reserved,
              1,
            );
            process.env.NODE_ENV = "production";
            process.env.ZUMA_ENVIRONMENT = "production";
            process.env.VERCEL = "1";
            assert.equal(await commerce.product("test-" + row.id), null);
            assert.equal(await catalog.getPublicProduct(row.productId), null);
            assert.equal((await commerce.cart(input.lines))[0].canBuy, false);
            await assert.rejects(commerce.quote(input));
            assert(!(await commerce.sitemapProducts()).some((p) => p.slug === "test-" + row.id));
          } finally {
            for (const [k, v] of Object.entries(before)) {
              if (v === undefined) {
                delete process.env[k];
              } else {
                process.env[k] = v;
              }
            }
          }
        },
      );
      await t.test(
        "provisionales reales: error de auditoría revierte toda la conversión",
        async () => {
          const before = {
            NODE_ENV: process.env.NODE_ENV,
            ZUMA_ENVIRONMENT: process.env.ZUMA_ENVIRONMENT,
            ZUMA_DEV_PROJECT_REF: process.env.ZUMA_DEV_PROJECT_REF,
            VERCEL: process.env.VERCEL,
          };
          try {
            Object.assign(process.env, {
              NODE_ENV: "development",
              ZUMA_ENVIRONMENT: "development",
              ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
            });
            delete process.env.VERCEL;
            const row = await source("10000"),
              client = await fixture.pool.connect();
            let plan;
            try {
              plan = provisionalPlan(await readCatalogReviewRecords(client, true, row.id));
            } finally {
              client.release();
            }
            let auditAttempted = false;
            const failing = {
              connect: async () => {
                const c = await fixture.pool.connect();
                return {
                  query: (sql, values) => {
                    if (sql.startsWith("INSERT INTO zuma.admin_audit_events")) {
                      auditAttempted = true;
                    }
                    return c.query(
                      sql.startsWith("INSERT INTO zuma.admin_audit_events") ? "SELECT 1/0" : sql,
                      sql.startsWith("INSERT INTO zuma.admin_audit_events") ? undefined : values,
                    );
                  },
                  release: (d) => c.release(d),
                };
              },
            };
            await assert.rejects(
              new ProvisionalCatalogRepository(failing).seedBatch(fixture.adminId, plan.rows, {
                url: `https://emdbwbiybqbotwdtlula.supabase.co/storage/v1/object/public/zuma-product-images/${PROVISIONAL_PLACEHOLDER_KEY}`,
                alt: PROVISIONAL_LABEL,
              }),
            );
            assert.equal(auditAttempted, true);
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
                await fixture.adminQuery("SELECT status FROM zuma.products WHERE id=$1", [
                  row.productId,
                ])
              ).rows[0].status,
              "draft",
            );
          } finally {
            for (const [k, v] of Object.entries(before)) {
              if (v === undefined) {
                delete process.env[k];
              } else {
                process.env[k] = v;
              }
            }
          }
        },
      );
      await t.test(
        "recuperación provisional: inspección, cambios posteriores bloqueados y restauración exclusiva",
        async () => {
          const keys = ["NODE_ENV", "ZUMA_ENVIRONMENT", "ZUMA_DEV_PROJECT_REF", "VERCEL"],
            before = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
          try {
            Object.assign(process.env, {
              NODE_ENV: "development",
              ZUMA_ENVIRONMENT: "development",
              ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
            });
            delete process.env.VERCEL;
            const row = await source("10001"),
              client = await fixture.pool.connect();
            let plan;
            try {
              plan = provisionalPlan(await readCatalogReviewRecords(client, true, row.id));
            } finally {
              client.release();
            }
            const placeholder = {
              url: `https://emdbwbiybqbotwdtlula.supabase.co/storage/v1/object/public/zuma-product-images/${PROVISIONAL_PLACEHOLDER_KEY}`,
              alt: PROVISIONAL_LABEL,
            };
            const backup = {
              projectRef: "emdbwbiybqbotwdtlula",
              purpose: PROVISIONAL_PURPOSE,
              immutable: await immutable({ query: fixture.adminQuery }),
              products: (
                await fixture.adminQuery(
                  "SELECT to_jsonb(p) AS row FROM zuma.products p WHERE id=$1",
                  [row.productId],
                )
              ).rows.map((r) => r.row),
              actor: [{ user_id: fixture.adminId }],
            };
            await new ProvisionalCatalogRepository(fixture.pool).seedBatch(
              fixture.adminId,
              plan.rows,
              placeholder,
            );
            plan.placeholderUrl = placeholder.url;
            const inspection = await restoreProvisional(fixture.adminQuery, backup, plan);
            assert.equal(inspection.restorable, 1);
            assert.equal(inspection.applied, false);
            await fixture.adminQuery(
              "UPDATE zuma.product_variants SET regular_price_cents=10002 WHERE id=$1",
              [plan.rows[0].variantId],
            );
            await assert.rejects(restoreProvisional(fixture.adminQuery, backup, plan, true), {
              message: /recovery_variant_changed/,
            });
            assert.equal(
              (
                await fixture.adminQuery(
                  "SELECT count(*)::int AS count FROM zuma.catalog_commercial_approvals WHERE source_id=$1",
                  [row.id],
                )
              ).rows[0].count,
              1,
            );
            await fixture.adminQuery(
              "UPDATE zuma.product_variants SET regular_price_cents=10001 WHERE id=$1",
              [plan.rows[0].variantId],
            );
            const restored = await restoreProvisional(fixture.adminQuery, backup, plan, true);
            assert.equal(restored.restorable, 1);
            assert.equal(restored.applied, true);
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
                  "SELECT status,primary_image_url FROM zuma.products WHERE id=$1",
                  [row.productId],
                )
              ).rows[0].status,
              "draft",
            );
            assert.deepEqual(await immutable({ query: fixture.adminQuery }), backup.immutable);
          } finally {
            for (const [k, v] of Object.entries(before)) {
              if (v === undefined) {
                delete process.env[k];
              } else {
                process.env[k] = v;
              }
            }
          }
        },
      );
      await t.test(
        "taxonomías provisionales: fechas equivalentes y detección exacta de microsegundos",
        async () => {
          const data = [];
          await fixture.adminQuery("UPDATE zuma.brands SET is_active=false WHERE id=$1", [brandId]);
          await fixture.adminQuery("UPDATE zuma.categories SET is_active=false WHERE id=$1", [
            categoryId,
          ]);
          const backup = {};
          for (const table of ["brands", "categories"]) {
            backup[table] = JSON.parse(
              JSON.stringify(
                (await fixture.adminQuery(`SELECT * FROM zuma.${table} ORDER BY id`)).rows,
              ),
            );
            const row = (
              await fixture.adminQuery(
                `SELECT count(*)::int AS count,encode(sha256(convert_to(coalesce(string_agg(encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex'),'' ORDER BY encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex')),''),'UTF8')),'hex') AS sha256 FROM zuma.${table} t`,
              )
            ).rows[0];
            data.push({ name: table, ...row });
          }
          backup.baseline = { data };
          const plan = { rows: [{ eligible: true, brandId, categoryId }] },
            c = { query: fixture.adminQuery };
          const instant = (
            await fixture.adminQuery(
              "SELECT to_jsonb(b)->>'created_at' AS value FROM zuma.brands b WHERE id=$1",
              [brandId],
            )
          ).rows[0].value;
          const old = backup.brands.find((b) => b.id === brandId);
          assert.notEqual(instant, old.created_at);
          assert.equal(Date.parse(instant), Date.parse(old.created_at));
          await fixture.adminQuery("UPDATE zuma.brands SET is_active=true WHERE id=$1", [brandId]);
          await fixture.adminQuery("UPDATE zuma.categories SET is_active=true WHERE id=$1", [
            categoryId,
          ]);
          await verifyTaxonomies(c, backup, plan);
          await fixture.adminQuery(
            "UPDATE zuma.brands SET created_at=created_at+interval '1 microsecond' WHERE id=$1",
            [brandId],
          );
          await assert.rejects(verifyTaxonomies(c, backup, plan), { message: /taxonomy_changed/ });
          await fixture.adminQuery(
            "UPDATE zuma.brands SET created_at=created_at-interval '1 microsecond' WHERE id=$1",
            [brandId],
          );
          await verifyTaxonomies(c, backup, plan);
        },
      );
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
