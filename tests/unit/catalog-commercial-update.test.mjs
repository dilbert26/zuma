import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { CatalogCommercialUpdateRepository } from "../../src/repositories/catalog-commercial-update.ts";
import { CatalogUpdatePlanRepository } from "../../src/repositories/catalog-update-plan.ts";
import { CatalogApprovalRepository } from "../../src/repositories/catalog-approval.ts";
import { CATALOG_UPDATE_MARKER } from "../../src/repositories/catalog-update-state.ts";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "../../src/config/development-schema.ts";
import { updateSheet, updateRevision } from "../../src/services/catalog/update-sheet.ts";
import { encodeApprovalCsv, decodeApprovalCsv } from "../../src/services/catalog/approval-sheet.ts";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import {
  commercialProof,
  commercialBlocker,
  definitiveUpdateMatches,
} from "../../src/services/catalog/commercial-update.ts";
import { handleCatalogUpdatePlan } from "../../src/services/administration/catalog-update-http.ts";
import { PHOTO_BASE, PHOTO_BUCKET } from "../../src/schemas/product-photos.ts";
import { PROVISIONAL_PLACEHOLDER_KEY } from "../../src/config/provisional-catalog.ts";

function access(actor = "synthetic-admin", valid = true, fresh = true) {
  const now = new Date();
  return {
    now: () => now,
    readSession: async () =>
      valid
        ? {
            user: { id: actor },
            session: {
              id: "synthetic-session",
              userId: actor,
              createdAt: new Date(+now - (fresh ? 1000 : 3600000)),
              expiresAt: new Date(+now + 60000),
            },
          }
        : null,
    readBinding: async () => ({ userId: actor, enabled: true }),
  };
}
async function development(work) {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, {
      NODE_ENV: "development",
      ZUMA_ENVIRONMENT: "development",
      ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
    });
    delete process.env.VERCEL;
    return await work();
  } finally {
    for (const k of ["NODE_ENV", "ZUMA_ENVIRONMENT", "ZUMA_DEV_PROJECT_REF", "VERCEL"]) {
      if (saved[k] === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = saved[k];
      }
    }
  }
}
function synthetic(index) {
  const hash = "b".repeat(64),
    photoId = randomUUID(),
    sourceId = randomUUID(),
    productId = randomUUID(),
    variantId = randomUUID();
  const evidence = {
    brand: "esika",
    code: String(index + 90000),
    name: "Artículo sintético " + index,
    category: "perfumes",
    description: "Exclusivo de pruebas simuladas",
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
        conditions: "Sin precio histórico sintético",
        campaign: "2026-18",
        page: 1,
        documentSha256: hash,
      },
    ],
    sources: [
      { document: "esika_202618.pdf", documentSha256: hash, page: 1, originalSha256: hash },
    ],
    confidence: "high",
    review: { state: "verified", method: "visual-original-and-ocr", notes: "Evidencia sintética" },
    photo: null,
  };
  const record = {
    variantId,
    productId,
    sku: "ZUMA-TEST-ESIKA-" + evidence.code,
    name: evidence.name,
    label: "50 ml · 50 ml",
    price: "10000",
    cost: "5000",
    physical: 12,
    reserved: 0,
    mode: "stock",
    active: true,
    status: "published",
    dataState: "PROVISIONAL_DE_PRUEBA",
  };
  const raw = {
    source_id: sourceId,
    product_id: productId,
    request_sha256: digest(evidence),
    brand: "esika",
    commercial_code: evidence.code,
    evidence,
    specifications: evidence.specifications,
    name: evidence.name,
    status: record.status,
    category: "Perfumes",
    brand_id: randomUUID(),
    category_id: randomUUID(),
    brand_active: true,
    category_active: true,
    primary_image_url: "https://images.example.invalid/" + index + ".webp",
    photo: {
      id: photoId,
      url: "https://images.example.invalid/" + index + ".webp",
      sha256: hash,
      width: 400,
      height: 600,
    },
    variants: [],
    approval: {
      operation_id: randomUUID(),
      request_sha256: hash,
      administrator_id: "synthetic-admin",
      variant_id: variantId,
      provisional: true,
    },
  };
  return { record, raw };
}
function fixture(count = 3) {
  let records = Array.from({ length: count }, (_, i) => synthetic(i));
  let batches = [],
    events = [],
    movements = [],
    audits = [],
    backup = null;
  const locks = new Map(),
    calls = [];
  let failAt = "",
    uncertain = false,
    installed = true,
    badTarget = false,
    verified = true,
    permission = true,
    pendingCreation = false,
    acquired = 0;
  const state = () => structuredClone({ records, batches, events, movements, audits });
  const restore = (s) => ({ records, batches, events, movements, audits } = s);
  const pool = {
    connect: async () => {
      acquired++;
      let snapshot = null,
        committed = false;
      const owner = randomUUID();
      return {
        async query(sql, values = []) {
          calls.push({ sql, values });
          if (sql === "BEGIN") {
            return { rows: [], command: "BEGIN" };
          }
          if (sql.startsWith("SET LOCAL")) {
            return { rows: [] };
          }
          if (sql === "ROLLBACK") {
            if (snapshot && !committed) {
              restore(snapshot);
            }
            for (const [k, v] of locks) {
              if (v === owner) {
                locks.delete(k);
              }
            }
            return { rows: [], command: "ROLLBACK" };
          }
          if (sql === "COMMIT") {
            committed = true;
            for (const [k, v] of locks) {
              if (v === owner) {
                locks.delete(k);
              }
            }
            if (uncertain) {
              uncertain = false;
              throw new Error("synthetic commit uncertainty");
            }
            return { rows: [], command: "COMMIT" };
          }
          if (sql.startsWith("SELECT current_database")) {
            return {
              rows: [
                {
                  database: "postgres",
                  role: "zuma_app",
                  marker: {
                    ...JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER),
                    ...(badTarget ? { projectRef: "wrong" } : {}),
                  },
                  approvals: "zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula",
                  extension: "zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula",
                  ssl: true,
                  version: "TLSv1.3",
                },
              ],
            };
          }
          if (sql.startsWith("SELECT obj_description(to_regclass('zuma.catalog_update_batches')")) {
            return {
              rows: [
                {
                  batches: installed ? CATALOG_UPDATE_MARKER : null,
                  updates: installed ? CATALOG_UPDATE_MARKER : null,
                },
              ],
            };
          }
          if (sql.includes("FOR SHARE OF s")) {
            return { rows: permission ? [{ allowed: true }] : [] };
          }
          if (sql.includes("pg_try_advisory_xact_lock")) {
            const key = values[0],
              held = locks.get(key);
            if (held && held !== owner) {
              return { rows: [{ locked: false }] };
            }
            locks.set(key, owner);
            return { rows: [{ locked: true }] };
          }
          if (sql.startsWith("SELECT id,administrator_id,request_sha256")) {
            return { rows: batches.filter((b) => b.id === values[0]) };
          }
          if (sql.startsWith("SELECT operation_id,variant_id,sku,intent")) {
            return { rows: events.filter((e) => e.batch_id === values[0]) };
          }
          if (sql.startsWith("SELECT id FROM zuma.product_creation_operations")) {
            return { rows: pendingCreation ? [{ id: randomUUID() }] : [] };
          }
          if (sql.startsWith("SELECT v.id AS")) {
            return {
              rows: records
                .filter((r) => !Array.isArray(values[0]) || values[0].includes(r.record.sku))
                .map((r) => structuredClone(r.record)),
            };
          }
          if (sql.startsWith("SELECT s.id AS source_id")) {
            return {
              rows: records
                .filter((r) => !values[1] || values[1].includes(r.record.productId))
                .map((r) => ({
                  ...structuredClone(r.raw),
                  variants: [
                    {
                      id: r.record.variantId,
                      sku: r.record.sku,
                      label: r.record.label,
                      cost: r.record.cost,
                      price: r.record.price,
                      physical: r.record.physical,
                      reserved: r.record.reserved,
                      mode: r.record.mode,
                      active: r.record.active,
                    },
                  ],
                })),
            };
          }
          if (sql.includes("SELECT ph.product_id,proof.family")) {
            return {
              rows: verified
                ? records.map((r) => ({
                    product_id: r.record.productId,
                    clear: Math.min(r.raw.photo.width, r.raw.photo.height) >= 200,
                  }))
                : [],
            };
          }
          if (sql.startsWith("SELECT DISTINCT ON (variant_id)")) {
            return {
              rows: records.flatMap((r) => {
                const event = events
                  .filter((e) => e.variant_id === r.record.variantId)
                  .sort((a, b) => b.version - a.version)[0];
                return event ? [event] : [];
              }),
            };
          }
          if (sql.startsWith("SELECT operation_id FROM zuma.catalog_variant_updates")) {
            return { rows: events.filter((e) => values[0].includes(e.operation_id)) };
          }
          if (sql.startsWith("SELECT variant_id,max(version)")) {
            return {
              rows: records.map((r) => ({
                variant_id: r.record.variantId,
                version: Math.max(
                  0,
                  ...events
                    .filter((e) => e.variant_id === r.record.variantId)
                    .map((e) => e.version),
                ),
              })),
            };
          }
          if (sql.startsWith("SELECT b.id AS")) {
            return {
              rows: batches
                .filter((b) => b.administrator_id === values[0])
                .map((b) => ({
                  batchId: b.id,
                  planSha256: b.plan_sha256,
                  count: b.payload.rows.length,
                  appliedCount: events.filter((e) => e.batch_id === b.id).length,
                })),
            };
          }
          if (
            sql.startsWith("SELECT ") &&
            (sql.includes("FOR UPDATE") || sql.includes("FOR SHARE"))
          ) {
            return { rows: [] };
          }
          if (/^(INSERT|UPDATE)/.test(sql)) {
            if (!snapshot) {
              snapshot = state();
            }
            if (failAt && sql.includes(failAt)) {
              throw new Error("synthetic write failure");
            }
            if (sql.startsWith("INSERT INTO zuma.catalog_update_batches")) {
              batches.push({
                id: values[0],
                administrator_id: values[1],
                request_sha256: values[2],
                plan_sha256: values[3],
                payload: JSON.parse(values[4]),
                confirmed_at: new Date(),
              });
              return { rows: [], rowCount: 1 };
            }
            const packed = JSON.parse(values[0]);
            if (sql.startsWith("UPDATE zuma.product_variants")) {
              assert.doesNotMatch(sql, /updated_at/);
              for (const change of packed) {
                const r = records.find((r) => r.record.variantId === change.variant_id);
                r.record.price = change.price;
                r.record.cost = change.cost;
              }
              return { rows: [], rowCount: packed.length };
            }
            if (sql.startsWith("UPDATE zuma.inventory_balances")) {
              for (const change of packed.filter((p) => p.stock_changed)) {
                records.find((r) => r.record.variantId === change.variant_id).record.physical =
                  change.physical;
              }
              return { rows: [], rowCount: packed.filter((p) => p.stock_changed).length };
            }
            if (sql.startsWith("INSERT INTO zuma.catalog_variant_updates")) {
              events.push(...packed.map((p) => ({ ...p, created_at: new Date() })));
              return { rows: [], rowCount: packed.length };
            }
            if (sql.startsWith("INSERT INTO zuma.inventory_movements")) {
              movements.push(...packed.filter((p) => p.stock_changed));
              return { rows: [], rowCount: packed.filter((p) => p.stock_changed).length };
            }
            if (sql.startsWith("INSERT INTO zuma.admin_audit_events")) {
              audits.push(...packed.filter((p) => p.changed_fields.length));
              return { rows: [], rowCount: packed.filter((p) => p.changed_fields.length).length };
            }
          }
          throw new Error("Unexpected synthetic SQL phase");
        },
        release() {
          for (const [k, v] of locks) {
            if (v === owner) {
              locks.delete(k);
            }
          }
        },
      };
    },
  };
  return {
    pool,
    state,
    calls,
    records: () => records,
    options: (options) => {
      ({
        failAt = failAt,
        uncertain = uncertain,
        installed = installed,
        badTarget = badTarget,
        verified = verified,
        permission = permission,
        pendingCreation = pendingCreation,
      } = options);
    },
    acquired: () => acquired,
    save: () => {
      backup = state();
    },
    restore: () => restore(backup),
  };
}
function csv(f, indices = [0], patch = {}) {
  const rows = indices.map((i) => f.records()[i].record),
    matrix = decodeApprovalCsv(updateSheet(rows));
  for (let i = 1; i < matrix.length; i++) {
    Object.assign(matrix[i], {
      0: "SI",
      11: "120.01",
      12: "60.00",
      13: "8",
      14: "COMERCIAL",
      15: "Decisión sintética del propietario",
      ...patch,
    });
  }
  return encodeApprovalCsv(matrix);
}
async function confirmed(f, text = csv(f), options = {}) {
  const plans = new CatalogUpdatePlanRepository(f.pool),
    repository = new CatalogCommercialUpdateRepository(f.pool),
    preview = await plans.preview(access(), { text });
  const input = {
    text,
    batchId: randomUUID(),
    expectedSha256: preview.planSha256,
    confirm: true,
    valuesConfirmed: true,
    identityConfirmed: true,
    photoConfirmed: true,
    ...options,
  };
  const receipt = await repository.confirm(access(), input);
  return {
    repository,
    plans,
    input,
    receipt,
    apply: { batchId: receipt.batchId, expectedSha256: receipt.planSha256, apply: true },
  };
}

test("comercial: confirmación durable respalda sin cambiar valores; aplica solo seleccionados y conserva fotos/SKU/reservas", async () =>
  development(async () => {
    const f = fixture(),
      before = f.state(),
      c = await confirmed(f, csv(f, [0, 1]));
    assert.equal(c.receipt.applied, false);
    assert.equal(f.state().batches.length, 1);
    assert.deepEqual(f.state().records, before.records);
    assert.equal(c.receipt.rows[0].before.price, "10000");
    assert.equal(c.receipt.rows[0].input.price, "12001");
    const applied = await c.repository.apply(access(), c.apply);
    assert.equal(applied.applied, true);
    assert.equal(f.state().events.length, 2);
    assert.equal(f.state().movements.length, 2);
    assert.equal(f.state().records[0].record.price, "12001");
    assert.equal(f.state().records[0].record.cost, "6000");
    assert.equal(f.state().records[0].record.physical, 8);
    assert.equal(f.state().records[0].record.sku, before.records[0].record.sku);
    assert.equal(f.state().records[0].record.reserved, 0);
    assert.deepEqual(f.state().records[0].raw, before.records[0].raw);
    assert.deepEqual(f.state().records[2], before.records[2]);
    const matrix = decodeApprovalCsv(await c.plans.template(access(), {}));
    Object.assign(matrix[1], { 0: "SI", 11: "121.00", 14: "PRUEBA", 15: "Revisión sintética" });
    const refreshed = await c.plans.preview(access(), { text: encodeApprovalCsv(matrix) });
    assert.equal(refreshed.rows[0].current.dataState, "COMERCIAL_DEFINITIVO");
    assert.ok(refreshed.blockers.length);
    const summary = await new CatalogApprovalRepository(f.pool).list(access(), {});
    assert.equal(summary.summary.provisional, 1);
    assert.equal(summary.summary.approved, 2);
  }));
test("comercial: reintentos exactos de confirmación/aplicación no duplican historial ni stock", async () =>
  development(async () => {
    const f = fixture(),
      c = await confirmed(f);
    await c.repository.apply(access(), c.apply);
    const before = f.state();
    assert.equal((await c.repository.confirm(access(), c.input)).applied, true);
    assert.equal((await c.repository.apply(access(), c.apply)).reused, true);
    assert.deepEqual(f.state(), before);
    await assert.rejects(() =>
      c.repository.confirm(access(), {
        ...c.input,
        text: c.input.text.replace("120.01", "121.01"),
      }),
    );
    assert.equal(
      (
        await c.repository.status(access(), {
          batchId: c.apply.batchId,
          expectedSha256: c.apply.expectedSha256,
        })
      ).applied,
      true,
    );
    assert.equal((await c.repository.history(access())).batches.length, 1);
  }));
test("comercial: otra identidad, sesión ausente/antigua y destino diferente no autorizan cambios", async () =>
  development(async () => {
    const f = fixture(),
      c = await confirmed(f),
      before = f.state();
    await assert.rejects(() => c.repository.apply(access("other-admin"), c.apply));
    await assert.rejects(() =>
      c.repository.status(access("other-admin"), {
        batchId: c.apply.batchId,
        expectedSha256: c.apply.expectedSha256,
      }),
    );
    const acquired = f.acquired();
    await assert.rejects(() => c.repository.apply(access("synthetic-admin", false), c.apply));
    await assert.rejects(() => c.repository.apply(access("synthetic-admin", true, false), c.apply));
    assert.equal(f.acquired(), acquired);
    f.options({ badTarget: true });
    await assert.rejects(() => c.repository.apply(access(), c.apply));
    assert.deepEqual(f.state(), before);
    process.env.ZUMA_ENVIRONMENT = "production";
    await assert.rejects(() => c.repository.apply(access(), c.apply));
    assert.deepEqual(f.state(), before);
  }));
test("comercial: cambios concurrentes de precio, reserva, fotografía o identidad bloquean todo el lote", async () =>
  development(async () => {
    for (const kind of ["price", "reserved", "photo", "identity", "pendingCreation"]) {
      const f = fixture(),
        c = await confirmed(f, csv(f, [0, 1]));
      if (kind === "price") {
        f.records()[1].record.price = "10001";
      }
      if (kind === "reserved") {
        f.records()[1].record.reserved = 9;
      }
      if (kind === "photo") {
        f.options({ verified: false });
      }
      if (kind === "pendingCreation") {
        f.options({ pendingCreation: true });
      }
      if (kind === "identity") {
        f.records()[1].raw.name = "Otra identidad";
      }
      const before = f.state();
      await assert.rejects(() => c.repository.apply(access(), c.apply));
      assert.deepEqual(f.state(), before);
      assert.equal(f.state().events.length, 0);
    }
  }));
test("comercial: nunca hereda importes o stock simulados y exige aprobación expresa de identidad/foto", async () =>
  development(async () => {
    for (const patch of [{ 11: "" }, { 12: "" }, { 13: "" }]) {
      const f = fixture();
      await assert.rejects(() => confirmed(f, csv(f, [0], patch)));
      assert.equal(f.state().batches.length, 0);
    }
    for (const options of [
      { identityConfirmed: false },
      { photoConfirmed: false },
      { valuesConfirmed: false },
    ]) {
      const f = fixture();
      await assert.rejects(() => confirmed(f, csv(f), options));
      assert.equal(f.state().batches.length, 0);
    }
    for (const option of [{ verified: false }, { installed: false }]) {
      const f = fixture();
      f.options(option);
      await assert.rejects(() => confirmed(f));
      assert.equal(f.state().batches.length, 0);
    }
    const f = fixture();
    f.records()[0].record.reserved = 1;
    await assert.rejects(() => confirmed(f));
    const small = fixture();
    small.records()[0].raw.photo.width = 120;
    assert.equal((await confirmed(small)).receipt.applied, false);
  }));
test("comercial: fotografía opcional mantiene evidencia de identidad y no utiliza imágenes ajenas", async () =>
  development(async () => {
    for (const image of [
      null,
      `${PHOTO_BASE}/object/public/${PHOTO_BUCKET}/${PROVISIONAL_PLACEHOLDER_KEY}`,
    ]) {
      const f = fixture();
      f.records()[0].raw.photo = null;
      f.records()[0].raw.primary_image_url = image;
      f.options({ verified: false });
      const c = await confirmed(f, csv(f), { photoConfirmed: false });
      assert.equal(c.receipt.rows[0].proof.photoId, null);
      assert.equal(c.receipt.rows[0].proof.photoSha256, null);
      const result = await c.repository.apply(access(), c.apply);
      assert.equal(result.history[0].after_data.dataState, "COMERCIAL_DEFINITIVO");
      assert.equal(f.records()[0].raw.primary_image_url, image);
    }
    const wrong = fixture();
    wrong.options({ verified: false });
    wrong.records()[0].raw.primary_image_url = "https://images.example.invalid/otro-articulo.webp";
    await assert.rejects(() => confirmed(wrong, csv(wrong), { photoConfirmed: false }));
    assert.equal(wrong.state().batches.length, 0);
  }));
test("comercial: PRUEBA no se vuelve definitivo; encargo no inventa inventario; cero real es explícito", async () =>
  development(async () => {
    const f = fixture();
    f.records()[0].record.reserved = 2;
    const c = await confirmed(f, csv(f, [0], { 14: "PRUEBA", 12: "", 13: "2" }));
    await c.repository.apply(access(), c.apply);
    assert.equal(f.state().events[0].after_data.dataState, "PROVISIONAL_DE_PRUEBA");
    assert.equal(f.state().records[0].record.reserved, 2);
    assert.equal(f.state().records[0].record.cost, "5000");
    const empty = fixture(),
      z = await confirmed(empty, csv(empty, [0], { 12: "0", 13: "0" }));
    await z.repository.apply(access(), z.apply);
    assert.equal(empty.state().records[0].record.physical, 0);
    assert.equal(empty.state().records[0].record.cost, "0");
    const request = fixture();
    request.records()[0].record.mode = "on_request";
    request.records()[0].record.physical = null;
    request.records()[0].record.reserved = null;
    const r = await confirmed(request, csv(request, [0], { 13: "" }));
    await r.repository.apply(access(), r.apply);
    assert.equal(request.state().movements.length, 0);
  }));
test("comercial: fallo de historial, movimientos o auditoría revierte todas las variantes", async () =>
  development(async () => {
    for (const failAt of [
      "INSERT INTO zuma.catalog_variant_updates",
      "INSERT INTO zuma.inventory_movements",
      "INSERT INTO zuma.admin_audit_events",
    ]) {
      const f = fixture(),
        c = await confirmed(f, csv(f, [0, 1])),
        before = f.state();
      f.options({ failAt });
      await assert.rejects(() => c.repository.apply(access(), c.apply));
      assert.deepEqual(f.state(), before);
      assert.ok(f.calls.some((q) => q.sql === "ROLLBACK"));
    }
  }));
test("comercial: COMMIT incierto se consulta sin repetir automáticamente; no duplica movimientos", async () =>
  development(async () => {
    const f = fixture(),
      c = await confirmed(f);
    f.options({ uncertain: true });
    await assert.rejects(() => c.repository.apply(access(), c.apply));
    assert.equal(f.calls.filter((q) => q.sql.startsWith("UPDATE zuma.product_variants")).length, 1);
    const status = await c.repository.status(access(), {
      batchId: c.apply.batchId,
      expectedSha256: c.apply.expectedSha256,
    });
    assert.equal(status.applied, true);
    assert.equal(f.state().movements.length, 1);
    assert.equal((await c.repository.apply(access(), c.apply)).reused, true);
    assert.equal(f.state().movements.length, 1);
  }));
test("comercial: dos aplicaciones simultáneas se excluyen; recuperación exacta reutiliza el resultado", async () =>
  development(async () => {
    const f = fixture(),
      c = await confirmed(f);
    const results = await Promise.allSettled([
      c.repository.apply(access(), c.apply),
      c.repository.apply(access(), c.apply),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(f.state().events.length, 1);
    assert.equal(f.state().movements.length, 1);
    assert.equal((await c.repository.apply(access(), c.apply)).reused, true);
  }));
test("comercial: un lote de 250 usa escrituras por conjuntos y no afecta variantes ajenas", async () =>
  development(async () => {
    const f = fixture(251),
      outside = structuredClone(f.records()[250]);
    const c = await confirmed(
      f,
      csv(
        f,
        Array.from({ length: 250 }, (_, i) => i),
      ),
    );
    await c.repository.apply(access(), c.apply);
    assert.equal(f.state().events.length, 250);
    assert.equal(f.calls.filter((q) => q.sql.startsWith("UPDATE zuma.product_variants")).length, 1);
    assert.deepEqual(f.records()[250], outside);
    const many = fixture(251);
    await assert.rejects(() =>
      confirmed(
        many,
        csv(
          many,
          Array.from({ length: 251 }, (_, i) => i),
        ),
      ),
    );
    assert.equal(many.state().batches.length, 0);
  }));
test("comercial: cambios de precio/costo o falta de evidencia de identidad pierden vigencia; no elimina la evidencia", async () =>
  development(async () => {
    const f = fixture(),
      r = f.records()[0],
      proof = commercialProof(r.record, r.raw, true);
    assert.ok(proof);
    assert.equal(
      commercialBlocker(
        { intent: "COMERCIAL", price: "1", cost: "0", physical: 0 },
        r.record,
        proof,
      ),
      null,
    );
    const event = {
      intent: "COMERCIAL",
      after_data: { ...r.record, dataState: "COMERCIAL_DEFINITIVO" },
      proof,
    };
    assert.equal(definitiveUpdateMatches(r.record, proof, event), true);
    assert.equal(definitiveUpdateMatches({ ...r.record, cost: "5001" }, proof, event), false);
    assert.equal(definitiveUpdateMatches(r.record, null, event), false);
    assert.equal(updateRevision(r.record).length, 64);
  }));
test("comercial HTTP: escrituras requieren origen exacto y sesión; errores no exponen detalles", async () => {
  const origin = "http://127.0.0.1:3001";
  let called = 0;
  const request = (sent) =>
    new Request(origin + "/api/admin/importados/actualizaciones?action=apply", {
      method: "POST",
      headers: { origin: sent, "content-type": "application/json", host: "127.0.0.1:3001" },
      body: "{}",
    });
  const dependencies = {
    enabled: true,
    origin,
    preview: async () => {},
    confirm: async () => {},
    apply: async () => {
      called++;
      throw new Error("synthetic internal SQL failure");
    },
  };
  assert.equal(
    (await handleCatalogUpdatePlan(request("https://example.invalid"), dependencies)).status,
    403,
  );
  assert.equal(called, 0);
  const result = await handleCatalogUpdatePlan(request(origin), dependencies);
  assert.equal(result.status, 503);
  assert.equal((await result.text()).includes("SQL"), false);
  assert.equal(called, 1);
});
test("comercial HTTP: importar, revisar, confirmar, aplicar y consultar usan el mismo lote", async () =>
  development(async () => {
    const f = fixture(),
      repository = new CatalogCommercialUpdateRepository(f.pool),
      plans = new CatalogUpdatePlanRepository(f.pool),
      origin = "http://127.0.0.1:3001";
    const dependencies = {
      enabled: true,
      origin,
      preview: (v) => plans.preview(access(), v),
      confirm: (v) => repository.confirm(access(), v),
      apply: (v) => repository.apply(access(), v),
      status: (v) => repository.status(access(), v),
    };
    const send = async (action, body) => {
      const r = await handleCatalogUpdatePlan(
        new Request(origin + "/api/admin/importados/actualizaciones?action=" + action, {
          method: "POST",
          headers: { origin, "content-type": "application/json", host: "127.0.0.1:3001" },
          body: JSON.stringify(body),
        }),
        dependencies,
      );
      assert.equal(r.status, 200);
      return r.json();
    };
    const text = csv(f),
      preview = await send("preview", { text });
    assert.equal(f.state().batches.length, 0);
    const receipt = await send("confirm", {
      text,
      batchId: randomUUID(),
      expectedSha256: preview.planSha256,
      confirm: true,
      valuesConfirmed: true,
      identityConfirmed: true,
      photoConfirmed: true,
    });
    assert.equal(receipt.applied, false);
    const identity = { batchId: receipt.batchId, expectedSha256: receipt.planSha256 };
    assert.equal((await send("apply", { ...identity, apply: true })).applied, true);
    assert.equal((await send("status", identity)).applied, true);
    assert.equal(f.state().events.length, 1);
  }));
test("comercial SQL: extensión aditiva, evidencia inmutable, permisos por columna y migraciones previas intactas", async () => {
  const source = await readFile(
    new URL("../../src/db/migrations/0010_catalog_commercial_updates.sql", import.meta.url),
    "utf8",
  );
  assert.equal((source.match(/CREATE TABLE zuma\./g) || []).length, 2);
  assert.match(source, /UNIQUE\(variant_id,version\)/);
  assert.match(source, /ON DELETE RESTRICT/);
  assert.match(source, /GRANT INSERT\(id,administrator_id/);
  assert.doesNotMatch(source, /\b(?:DROP|TRUNCATE|ALTER TABLE|GRANT UPDATE|GRANT DELETE)\b/);
  assert.match(source, /emdbwbiybqbotwdtlula/);
  const approved = JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER).migrations;
  Object.assign(approved, {
    "0008_catalog_sources.sql": "e2dedef60a34ea8ee8911f3bae539f499e967e82ac0b9849e776e09108f95ca5",
    "0009_catalog_commercial_approvals.sql":
      "9c63107a2d23c5bf729f0273ea26d69cacb00686be4a033e85a1b21d101e47f6",
  });
  for (const [file, expected] of Object.entries(approved)) {
    assert.equal(
      createHash("sha256")
        .update(await readFile(new URL("../../src/db/migrations/" + file, import.meta.url)))
        .digest("hex"),
      expected,
    );
  }
});
