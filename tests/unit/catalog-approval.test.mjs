import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "../../src/config/development-schema.ts";
import { readFile } from "node:fs/promises";
import { NextRequest } from "next/server.js";
import {
  catalogApprovalSchema,
  catalogApprovalBatchSchema,
} from "../../src/schemas/catalog-approval.ts";
import { reviewRecord, filterReviewRows } from "../../src/services/catalog/commercial-review.ts";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import { provisionalPlan, provisionalPrice } from "../../src/services/catalog/provisional-plan.ts";
import { provisionalDecision } from "../../src/repositories/provisional-catalog.ts";
import {
  provisionalCatalogEnabled,
  provisionalProductRestriction,
} from "../../src/config/provisional-catalog.ts";
import {
  CatalogApprovalRepository,
  validateApproval,
  assertImportedProductEditable,
} from "../../src/repositories/catalog-approval.ts";
import { handleCatalogApproval } from "../../src/services/administration/catalog-review-http.ts";
import {
  approvalSheetRows,
  parseApprovalSheet,
  encodeApprovalCsv,
  decodeApprovalCsv,
} from "../../src/services/catalog/approval-sheet.ts";
import {
  updateSheet,
  parseUpdateSheet,
  reviewUpdateRows,
  updateRevision,
  CatalogUpdatePlanError,
} from "../../src/services/catalog/update-sheet.ts";
import { CatalogUpdatePlanRepository } from "../../src/repositories/catalog-update-plan.ts";
import { handleCatalogUpdatePlan } from "../../src/services/administration/catalog-update-http.ts";

function updateRecord(overrides = {}) {
  return {
    variantId,
    productId,
    sku: "00123-ROSA",
    name: "Producto sintético",
    label: "Tono rosa",
    price: "12501",
    cost: "6000",
    physical: 12,
    reserved: 2,
    mode: "stock",
    active: true,
    status: "draft",
    dataState: "PROVISIONAL_DE_PRUEBA",
    ...overrides,
  };
}
function updateCsv(record, overrides = {}) {
  const matrix = decodeApprovalCsv(updateSheet([record]));
  Object.assign(matrix[1], {
    0: "SI",
    11: "126.02",
    14: "COMERCIAL",
    15: "Valores sintéticos para revisión",
    ...overrides,
  });
  return encodeApprovalCsv(matrix);
}
async function withUpdateEnvironment(work) {
  const names = ["NODE_ENV", "ZUMA_ENVIRONMENT", "ZUMA_DEV_PROJECT_REF", "VERCEL"];
  const previous = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  try {
    process.env.NODE_ENV = "development";
    process.env.ZUMA_ENVIRONMENT = "development";
    process.env.ZUMA_DEV_PROJECT_REF = "emdbwbiybqbotwdtlula";
    delete process.env.VERCEL;
    return await work();
  } finally {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
}

test("SKU: plantilla privada conserva ceros y no propone importes o existencias automáticamente", () => {
  const record = updateRecord(),
    matrix = decodeApprovalCsv(updateSheet([record]));
  assert.equal(matrix[1][2], "00123-ROSA");
  assert.equal(matrix[1][7], "125.01");
  assert.equal(matrix[1][8], "60.00");
  assert.deepEqual(matrix[1].slice(11), ["", "", "", "", ""]);
  assert.equal(parseUpdateSheet(updateSheet([record])).rows.length, 0);
  const parsed = parseUpdateSheet(updateCsv(record, { 11: "", 12: "0", 13: "0" }));
  assert.equal(parsed.rows[0].price, null);
  assert.equal(parsed.rows[0].cost, "0");
  assert.equal(parsed.rows[0].physical, 0);
});
test("SKU: revisión exacta, reservas y condición provisional no se convierten en aprobación comercial", () => {
  const record = updateRecord(),
    parsed = parseUpdateSheet(updateCsv(record, { 12: "61,50", 13: "14" }));
  const [review] = reviewUpdateRows(parsed.rows, [record]);
  assert.equal(review.proposed.price, "12602");
  assert.equal(review.proposed.cost, "6150");
  assert.equal(review.proposed.physical, 14);
  assert.equal(review.current.dataState, "PROVISIONAL_DE_PRUEBA");
  assert.match(review.warning, /no retira/);
  for (const changed of [
    { sku: "OTRO" },
    { variantId: randomUUID() },
    { reserved: 3 },
    { price: "12502" },
  ]) {
    assert.throws(
      () => reviewUpdateRows(parsed.rows, [{ ...record, ...changed }]),
      CatalogUpdatePlanError,
    );
  }
  assert.throws(
    () => reviewUpdateRows(parseUpdateSheet(updateCsv(record, { 13: "1" })).rows, [record]),
    /reservadas/,
  );
  const request = updateRecord({ mode: "on_request", physical: null, reserved: null });
  assert.throws(
    () => reviewUpdateRows(parseUpdateSheet(updateCsv(request, { 13: "0" })).rows, [request]),
    /reservadas/,
  );
});
test("SKU: rechaza fórmulas, negativos, decimales de stock, intentos inválidos y duplicados", () => {
  const record = updateRecord();
  for (const change of [
    { 11: "=1+2" },
    { 11: "1e2" },
    { 11: "-1" },
    { 11: "0" },
    { 11: "1.001" },
    { 12: "+1" },
    { 13: "1.5" },
    { 13: "-1" },
    { 14: "DEFINITIVO" },
    { 15: "" },
    { 2: "00123 rosa" },
    { 1: "not-an-operation" },
  ]) {
    assert.equal(parseUpdateSheet(updateCsv(record, change)).errors.length, 1);
  }
  const matrix = decodeApprovalCsv(updateCsv(record));
  matrix.push([...matrix[1]]);
  assert.ok(parseUpdateSheet(encodeApprovalCsv(matrix)).errors.length > 0);
  assert.throws(() => parseUpdateSheet("otra;hoja"), CatalogUpdatePlanError);
  const long = decodeApprovalCsv(updateCsv(record));
  while (long.length < 252) {
    long.push([...long[1]]);
  }
  assert.throws(() => parseUpdateSheet(encodeApprovalCsv(long)), CatalogUpdatePlanError);
});
test("SKU: propuesta y confirmación solo leen; identidad, revisión y administrador vinculados", async () =>
  withUpdateEnvironment(async () => {
    let record = updateRecord(),
      connected = 0,
      released = 0;
    const queries = [];
    const repository = new CatalogUpdatePlanRepository({
      connect: async () => {
        connected++;
        return {
          query: async (sql, params) => {
            queries.push({ sql, params });
            assert.match(sql.trimStart(), /^SELECT /);
            assert.equal(sql.includes(record.sku), false);
            return { rows: [record] };
          },
          release() {
            released++;
          },
        };
      },
    });
    const text = updateCsv(record),
      preview = await repository.preview(access(), { text });
    assert.equal(preview.errors.length, 0);
    assert.equal(preview.rows.length, 1);
    const confirm = { text, expectedSha256: preview.planSha256, confirm: true };
    assert.equal((await repository.confirmProposal(access(), confirm)).applied, false);
    assert.equal(
      (await repository.confirmProposal(access(), confirm)).planSha256,
      preview.planSha256,
    );
    await assert.rejects(() =>
      repository.confirmProposal(access({ actor: "another-admin" }), confirm),
    );
    await assert.rejects(() =>
      repository.confirmProposal(access(), { ...confirm, expectedSha256: "0".repeat(64) }),
    );
    record = { ...record, reserved: 3 };
    const stale = await repository.preview(access(), { text });
    assert.equal(stale.errors[0].row, 2);
    await assert.rejects(() => repository.confirmProposal(access(), confirm));
    const before = connected;
    await assert.rejects(() => repository.preview(access({ denied: true }), { text }));
    await assert.rejects(() => repository.preview(access({ fresh: false }), { text }));
    assert.equal(connected, before);
    process.env.ZUMA_ENVIRONMENT = "production";
    await assert.rejects(() => repository.template(access(), {}));
    assert.equal(connected, before);
    assert.equal(connected, released);
    assert.ok(queries.length > 0);
    assert.equal(updateRevision(record).length, 64);
  }));
test("SKU HTTP: CSRF, origen exacto, acción de aplicación inexistente y errores controlados", async () => {
  let calls = 0;
  const origin = "http://127.0.0.1:3001";
  const dependencies = {
    enabled: true,
    origin,
    preview: async () => {
      calls++;
      return { rows: [] };
    },
    confirm: async () => {
      calls++;
      return { applied: false };
    },
  };
  const request = (sentOrigin, action = "preview") =>
    new NextRequest(`${origin}/api/admin/importados/actualizaciones?action=${action}`, {
      method: "POST",
      headers: { origin: sentOrigin, "content-type": "application/json", host: "127.0.0.1:3001" },
      body: "{}",
    });
  assert.equal((await handleCatalogUpdatePlan(request(origin), dependencies)).status, 200);
  for (const external of [
    "https://example.invalid",
    "http://localhost:3001",
    "http://127.0.0.1:3002",
    "https://127.0.0.1:3001",
  ]) {
    assert.equal((await handleCatalogUpdatePlan(request(external), dependencies)).status, 403);
  }
  assert.equal(calls, 1);
  assert.equal((await handleCatalogUpdatePlan(request(origin, "apply"), dependencies)).status, 400);
  assert.equal(
    (await handleCatalogUpdatePlan(request(origin), { ...dependencies, enabled: false })).status,
    404,
  );
  assert.equal(calls, 1);
});

const id = randomUUID(),
  productId = randomUUID(),
  variantId = randomUUID(),
  categoryId = randomUUID(),
  brandId = randomUUID(),
  photoId = randomUUID();
const hash = "a".repeat(64),
  image = "https://images.example.invalid/synthetic.webp";
test("provisionales: solo precios explícitos individuales, sin dividir promociones por cantidad", () => {
  const base = item();
  const price = {
    ...base.prices[0],
    kind: "individual",
    basis: "per_item",
    campaignCents: "12501",
    regularCents: "20000",
    minimumQuantity: null,
    conditions: null,
  };
  const normal = { ...base, prices: [price] };
  assert.equal(provisionalPrice(normal).cents, "12501");
  assert.equal(provisionalPrice(normal).costCents, "6251");
  assert.equal(
    provisionalPrice({ ...normal, prices: [{ ...price, campaignCents: null }] }).cents,
    "20000",
  );
  assert.equal(
    provisionalPrice({ ...normal, prices: [price, { ...price, campaignCents: "12500" }] }).reason,
    "conflicting_prices",
  );
  assert.equal(
    provisionalPrice({
      ...normal,
      prices: [{ ...price, kind: "quantity", basis: "bundle_total", minimumQuantity: 2 }],
    }).eligible,
    false,
  );
  assert.equal(
    provisionalPrice({
      ...normal,
      prices: [{ ...price, conditions: "Compra otro artículo para acceder" }],
    }).eligible,
    false,
  );
  assert.equal(
    provisionalPrice({ ...normal, prices: [{ ...price, kind: "conditional" }] }).eligible,
    false,
  );
  assert.equal(
    provisionalPrice({ ...normal, prices: [{ ...price, campaignCents: null, regularCents: null }] })
      .reason,
    "missing_price",
  );
});
test("provisionales: set con código propio conserva precio conjunto y no agrega contenidos", () => {
  const base = item();
  base.specifications.kind = "set";
  base.specifications.saleUnit = "set";
  base.specifications.netContent = null;
  base.prices = [
    {
      ...base.prices[0],
      kind: "set",
      basis: "bundle_total",
      campaignCents: "25900",
      regularCents: null,
      conditions: "Perfume y crema incluidos en el set",
    },
  ];
  assert.equal(provisionalPrice(base).cents, "25900");
  assert.equal(provisionalPrice(base).costCents, "12950");
});
test("provisionales: plan estable, stock 10–15 y marcador que no constituye aprobación comercial", () => {
  const row = record();
  const evidence = item();
  evidence.prices = [
    {
      ...evidence.prices[0],
      kind: "individual",
      basis: "per_item",
      campaignCents: "12501",
      regularCents: "20000",
      minimumQuantity: null,
      conditions: null,
    },
  ];
  row.evidence = evidence;
  row.request_sha256 = digest(evidence);
  const a = provisionalPlan([row]),
    b = provisionalPlan([structuredClone(row)]);
  assert.deepEqual(a, b);
  const entry = a.rows[0];
  assert(entry.eligible);
  assert(entry.stock >= 10 && entry.stock <= 15);
  assert.match(entry.sku, /^ZUMA-TEST-/);
  const d = provisionalDecision(entry);
  assert.equal(d.provisional.commercialApproval, false);
  assert.equal(d.provisional.stockSimulated, true);
  assert.equal(d.provisional.projectRef, "emdbwbiybqbotwdtlula");
  assert.equal(d.variant.acquisitionCostCents, "6251");
  assert.deepEqual(entry.specifications, evidence.specifications);
});
test("provisionales: producción, Vercel y referencias ausentes nunca admiten los SKU de prueba", () => {
  const good = {
    NODE_ENV: "development",
    ZUMA_ENVIRONMENT: "development",
    ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
  };
  assert.equal(provisionalCatalogEnabled(good), true);
  for (const patch of [
    { NODE_ENV: "production" },
    { ZUMA_ENVIRONMENT: "production" },
    { VERCEL: "1" },
    { ZUMA_DEV_PROJECT_REF: undefined },
    { ZUMA_DEV_PROJECT_REF: "abcdefghijklmnopqrst" },
  ]) {
    assert.equal(provisionalCatalogEnabled({ ...good, ...patch }), false);
  }
  const saved = {
    NODE_ENV: process.env.NODE_ENV,
    ZUMA_ENVIRONMENT: process.env.ZUMA_ENVIRONMENT,
    VERCEL: process.env.VERCEL,
  };
  try {
    process.env.NODE_ENV = "production";
    process.env.ZUMA_ENVIRONMENT = "production";
    process.env.VERCEL = "1";
    assert.match(provisionalProductRestriction(), /NOT EXISTS.*ZUMA-TEST-/);
    assert.throws(() => provisionalProductRestriction("p;DELETE"));
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) {
        delete process.env[k];
      } else {
        process.env[k] = v;
      }
    }
  }
});
function item() {
  return {
    brand: "esika",
    code: "00001",
    name: "Artículo sintético",
    category: "perfumes",
    description: "Prueba sin datos comerciales",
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
        regularCents: "9900",
        campaignCents: "7700",
        kind: "individual",
        basis: "per_item",
        minimumQuantity: null,
        conditions: null,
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
      notes: "Ficha sintética de pruebas",
    },
    photo: null,
  };
}
function record() {
  const evidence = item();
  return {
    source_id: id,
    product_id: productId,
    request_sha256: digest(evidence),
    brand: "esika",
    commercial_code: "00001",
    evidence,
    specifications: evidence.specifications,
    name: evidence.name,
    status: "draft",
    category: "Perfumes",
    brand_id: brandId,
    category_id: categoryId,
    brand_active: true,
    category_active: true,
    primary_image_url: image,
    photo: { id: photoId, url: image, sha256: hash, width: 250, height: 300 },
    variants: [],
    approval: null,
  };
}
function decision(raw = record()) {
  return {
    operationId: randomUUID(),
    sourceId: id,
    commercialCode: raw.commercial_code,
    brand: raw.brand,
    revision: reviewRecord(raw).revision,
    variant: {
      sku: "SYNTHETIC-00001",
      label: "50 ml",
      acquisitionCostCents: "3000",
      regularPriceCents: "6000",
      availabilityMode: "stock",
      isActive: true,
    },
    stock: 2,
    identityConfirmed: true,
    photoApproved: true,
    activateTaxonomies: false,
    publish: false,
  };
}
function access({ denied = false, fresh = true, actor = "synthetic-admin" } = {}) {
  const now = new Date();
  return {
    now: () => now,
    readSession: async () =>
      denied
        ? null
        : {
            user: { id: actor },
            session: {
              id: "synthetic-session",
              userId: actor,
              createdAt: new Date(+now - (fresh ? 1000 : 3600000)),
              expiresAt: new Date(+now + 60000),
            },
          },
    readBinding: async () => ({ userId: actor, enabled: true }),
  };
}
function fixture({
  enabled = true,
  busy = false,
  failAudit = false,
  unauthorized = false,
  wrongTarget = false,
  commitUncertain = false,
  initial = record(),
} = {}) {
  let row = structuredClone(initial),
    snapshot,
    variants = 0,
    movements = 0,
    commits = 0,
    rollbacks = 0,
    closed = 0;
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      if (sql.includes("pg_try_advisory_xact_lock")) {
        return { rows: [{ locked: !busy }] };
      }
      if (sql === "BEGIN") {
        snapshot = structuredClone({ row, variants, movements });
      }
      if (sql === "ROLLBACK") {
        ({ row, variants, movements } = snapshot);
        rollbacks++;
      }
      if (sql === "COMMIT") {
        if (commitUncertain) {
          throw new Error("synthetic commit uncertainty");
        }
        commits++;
        return { command: "COMMIT", rows: [] };
      }
      if (sql.startsWith("SELECT current_database()")) {
        return {
          rows: [
            {
              database: "postgres",
              role: "zuma_app",
              marker: {
                ...JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER),
                projectRef: wrongTarget ? "wrong-project" : "emdbwbiybqbotwdtlula",
              },
              extension: enabled ? "zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula" : null,
              ssl: true,
              version: "TLSv1.3",
            },
          ],
        };
      }
      if (sql.includes("FOR SHARE OF s")) {
        return { rows: unauthorized ? [] : [{ allowed: true }] };
      }
      if (sql.startsWith("SELECT product_id FROM zuma.catalog_source_items")) {
        return { rows: [{ product_id: productId }] };
      }
      if (sql.startsWith("SELECT s.id AS source_id")) {
        return { rows: [structuredClone(row)] };
      }
      if (sql.startsWith("SELECT id, brand_id")) {
        return {
          rows: [
            {
              id: productId,
              brandId,
              categoryId,
              name: row.name,
              slug: "articulo-sintetico",
              description: "",
              status: row.status,
              isFeatured: false,
              primaryImage: row.primary_image_url
                ? { url: row.primary_image_url, alt: "Muestra" }
                : null,
            },
          ],
        };
      }
      if (sql.startsWith("SELECT count(*)")) {
        return { rows: [{ count: variants }] };
      }
      if (sql.startsWith("INSERT INTO zuma.product_variants")) {
        variants++;
        const variant = {
          id: variantId,
          productId,
          sku: values[2],
          label: values[3],
          acquisitionCostCents: values[4],
          regularPriceCents: values[5],
          availabilityMode: values[6],
          isActive: values[7],
        };
        row.variants.push(variant);
        return { rows: [variant] };
      }
      if (sql.startsWith("INSERT INTO zuma.inventory_movements")) {
        movements++;
      }
      if (sql.startsWith("INSERT INTO zuma.catalog_commercial_approvals")) {
        row.approval = {
          operation_id: values[1],
          request_sha256: values[2],
          administrator_id: values[4],
          variant_id: values[5],
        };
      }
      if (sql.startsWith("UPDATE zuma.products SET status='published'")) {
        row.status = "published";
      }
      if (sql.startsWith("INSERT INTO zuma.admin_audit_events") && failAudit) {
        throw new Error("synthetic audit error");
      }
      return { rows: [], rowCount: 1, command: sql };
    },
    release() {
      closed++;
    },
  };
  return {
    pool: { connect: async () => client },
    client,
    calls,
    state: () => ({ row, variants, movements, commits, rollbacks, closed }),
  };
}
test("revisión conserva evidencia, ceros iniciales, atributos y precios históricos separados", () => {
  const raw = record(),
    row = reviewRecord(raw);
  assert.equal(row.code, "00001");
  assert.equal(row.historicalPrices[0].campaignCents, "7700");
  assert.equal(row.specifications.netContent.unit, "ml");
  assert.equal(row.approved, false);
  assert.equal("acquisitionCostCents" in row, false);
  assert.match(row.proposedSku, /00001/);
  raw.evidence.name = "Nombre alterado";
  assert.throws(() => reviewRecord(raw));
});
test("no suma contenidos de sets y conserva los componentes y unidades", () => {
  const raw = record();
  raw.evidence.specifications = {
    ...raw.specifications,
    kind: "kit",
    saleUnit: "kit",
    netContent: null,
    components: [
      {
        name: "Perfume",
        code: "00002",
        quantity: 1,
        netContent: { value: "50", unit: "ml" },
        gift: false,
      },
      {
        name: "Crema",
        code: "00003",
        quantity: 1,
        netContent: { value: "130", unit: "g" },
        gift: false,
      },
    ],
  };
  raw.specifications = raw.evidence.specifications;
  raw.request_sha256 = digest(raw.evidence);
  const row = reviewRecord(raw);
  assert.equal(row.specifications.netContent, null);
  assert.equal(row.specifications.components.length, 2);
  assert(row.warnings.some((w) => w.includes("componentes")));
});
for (const unit of ["ml", "L", "g", "kg"]) {
  test(`contenido ${unit} no se convierte ni se supone`, () => {
    const raw = record();
    raw.evidence.specifications.netContent.unit = unit;
    raw.specifications = raw.evidence.specifications;
    raw.request_sha256 = digest(raw.evidence);
    assert.equal(reviewRecord(raw).specifications.netContent.unit, unit);
  });
}
test("códigos y unidades con incidencias conocidas bloquean la aprobación", () => {
  for (const [brand, code] of [
    ["esika", "10889"],
    ["lbel", "20352"],
    ["lbel", "07753"],
  ]) {
    const raw = record();
    raw.brand = brand;
    raw.commercial_code = code;
    raw.evidence.brand = brand;
    raw.evidence.code = code;
    raw.evidence.sources[0].document = `${brand}_202618.pdf`;
    raw.request_sha256 = digest(raw.evidence);
    assert(reviewRecord(raw).issues.length);
    assert.throws(
      () => validateApproval(raw, decision(raw)),
      (e) => e.reason === "issues",
    );
  }
});
test("filtros combinan marca, código, categoría, foto y estado; no requieren conversión", () => {
  const row = reviewRecord(record());
  assert.equal(
    filterReviewRows([row], {
      brand: "esika",
      q: "00001",
      category: "Perfumes",
      photo: "verified",
      state: "pending",
    }).length,
    1,
  );
  assert.equal(filterReviewRows([row], { brand: "cyzone" }).length, 0);
  assert.equal(filterReviewRows([row], { photo: "missing" }).length, 0);
});
test("foto pequeña se señala; URL ajena a la principal no cuenta como verificada", () => {
  const raw = record();
  raw.photo.width = 80;
  assert(reviewRecord(raw).warnings.some((w) => w.includes("pequeña")));
  raw.primary_image_url = "https://images.example.invalid/other.webp";
  assert.equal(reviewRecord(raw).photo, null);
});
test("aprobar no acepta importes ausentes, cero de venta, stock negativo ni confirmaciones implícitas", () => {
  for (const patch of [
    { stock: -1 },
    { identityConfirmed: false },
    { variant: { ...decision().variant, regularPriceCents: "0" } },
    { variant: { ...decision().variant, acquisitionCostCents: "" } },
    { variant: { ...decision().variant, regularPriceCents: "1.25" } },
  ]) {
    assert.equal(catalogApprovalSchema.safeParse({ ...decision(), ...patch }).success, false);
  }
  assert.equal(
    catalogApprovalSchema.safeParse({
      ...decision(),
      stock: 0,
      variant: { ...decision().variant, acquisitionCostCents: "0" },
    }).success,
    true,
  );
});
test("publicar admite fotografía opcional y exige disponibilidad; encargo no inventa stock", () => {
  for (const patch of [
    { publish: true, stock: 0 },
    { stock: 1, variant: { ...decision().variant, availabilityMode: "on_request" } },
  ]) {
    assert.equal(catalogApprovalSchema.safeParse({ ...decision(), ...patch }).success, false);
  }
  assert.equal(
    catalogApprovalSchema.safeParse({ ...decision(), publish: true, photoApproved: false }).success,
    true,
  );
  assert.equal(
    catalogApprovalSchema.safeParse({
      ...decision(),
      stock: 0,
      publish: true,
      variant: { ...decision().variant, availabilityMode: "on_request" },
    }).success,
    true,
  );
});
test("lotes no duplican fichas u operaciones ni superan 25 filas", () => {
  assert.equal(
    catalogApprovalBatchSchema.safeParse({ rows: [decision(), decision()] }).success,
    false,
  );
  assert.equal(
    catalogApprovalBatchSchema.safeParse({ rows: Array.from({ length: 26 }, decision) }).success,
    false,
  );
});
test("revisión no altera los importes usando precios históricos ni activa taxonomías", async () => {
  const f = fixture({ enabled: false }),
    store = new CatalogApprovalRepository(f.pool),
    input = decision();
  const preview = await store.preview(access(), { rows: [input] });
  assert.equal(preview.rows[0].regularPriceCents, "6000");
  assert.equal(preview.approvalEnabled, false);
  assert.equal(
    f.calls.some((c) => /^(?:INSERT|UPDATE)/.test(c.sql)),
    false,
  );
});
test("convertir crea una variante, saldo y movimiento auditado en una sola transacción", async () => {
  const f = fixture(),
    store = new CatalogApprovalRepository(f.pool);
  const result = await store.approve(access(), { rows: [decision()] });
  assert.equal(result.rows[0].state, "approved");
  assert.equal(f.state().variants, 1);
  assert.equal(f.state().movements, 1);
  assert.equal(f.state().commits, 1);
  assert.equal(f.state().row.status, "draft");
  assert.equal(
    f.calls.some((c) => c.sql.includes("INSERT INTO zuma.products")),
    false,
  );
  assert.equal(
    f.calls.some((c) => c.sql.includes("UPDATE zuma.catalog_source_items")),
    false,
  );
});
test("reintento exacto reutiliza aprobación sin duplicar variante ni stock", async () => {
  const f = fixture(),
    store = new CatalogApprovalRepository(f.pool),
    input = decision();
  await store.approve(access(), { rows: [input] });
  assert.equal((await store.approve(access(), { rows: [input] })).rows[0].state, "reused");
  assert.equal(f.state().variants, 1);
  assert.equal(f.state().movements, 1);
});
test("otro administrador, otro precio u otra operación no reutilizan una aprobación", async () => {
  const f = fixture(),
    store = new CatalogApprovalRepository(f.pool),
    input = decision();
  await store.approve(access(), { rows: [input] });
  for (const [actor, patch] of [
    [access({ actor: "other-admin" }), {}],
    [access(), { stock: 3 }],
    [access(), { operationId: randomUUID() }],
  ]) {
    assert.equal(
      (await store.approve(actor, { rows: [{ ...input, ...patch }] })).rows[0].reason,
      "already_approved",
    );
  }
  assert.equal(f.state().variants, 1);
});
test("revisión desactualizada, código sustituido o fotografía declarada pero ausente no escriben", async () => {
  for (const patch of [
    { revision: "b".repeat(64) },
    { commercialCode: "00002" },
    { brand: "cyzone" },
  ]) {
    const f = fixture(),
      store = new CatalogApprovalRepository(f.pool);
    const result = await store.approve(access(), { rows: [{ ...decision(), ...patch }] });
    assert.equal(result.rows[0].state, "rejected");
    assert.equal(f.state().variants, 0);
    assert.equal(f.state().rollbacks, 1);
  }
  const raw = record();
  raw.photo = null;
  const input = decision(raw);
  assert.throws(
    () => validateApproval(raw, input),
    (e) => e.reason === "photo",
  );
});
test("borrador sin foto es válido con decisión explícita; publicar exige taxonomías activas", () => {
  const raw = record();
  raw.photo = null;
  raw.primary_image_url = null;
  const d = { ...decision(raw), photoApproved: false };
  assert.doesNotThrow(() => validateApproval(raw, d));
  assert.doesNotThrow(() => validateApproval(raw, { ...d, publish: true }));
  raw.brand_active = false;
  raw.photo = record().photo;
  raw.primary_image_url = image;
  assert.throws(
    () => validateApproval(raw, { ...decision(raw), publish: true }),
    (e) => e.reason === "taxonomy",
  );
  assert.doesNotThrow(() =>
    validateApproval(raw, { ...decision(raw), publish: true, activateTaxonomies: true }),
  );
});
test("sesión ausente, revocada o antigua impide convertir; sin extensión y destino ajeno se bloquea", async () => {
  const f = fixture(),
    store = new CatalogApprovalRepository(f.pool);
  await assert.rejects(() => store.approve(access({ denied: true }), { rows: [decision()] }));
  await assert.rejects(() => store.approve(access({ fresh: false }), { rows: [decision()] }));
  assert.equal(f.calls.length, 0);
  for (const options of [{ enabled: false }, { wrongTarget: true }, { unauthorized: true }]) {
    const f = fixture(options),
      result = await new CatalogApprovalRepository(f.pool).approve(access(), {
        rows: [decision()],
      });
    assert.equal(f.state().variants, 0);
    assert(["rejected", "uncertain"].includes(result.rows[0].state));
  }
});
test("fallo de auditoría revierte variante y stock; COMMIT incierto no se reintenta", async () => {
  for (const options of [{ failAudit: true }, { commitUncertain: true }]) {
    const f = fixture(options),
      result = await new CatalogApprovalRepository(f.pool).approve(access(), {
        rows: [decision()],
      });
    assert.equal(result.rows[0].state, "uncertain");
    assert.equal(f.state().variants, 0);
    assert.equal(f.state().movements, 0);
    assert.equal(f.calls.filter((c) => c.sql === "BEGIN").length, 1);
  }
});
test("HTTP valida CSRF antes de delegar cualquier aprobación", async () => {
  let calls = 0;
  const dependencies = {
    enabled: true,
    origin: "http://127.0.0.1:3002",
    access: access(),
    preview: async () => {
      calls++;
      return { rows: [] };
    },
    approve: async () => {
      calls++;
      return { rows: [] };
    },
  };
  for (const origin of [
    "https://external.invalid",
    "http://127.0.0.1:3003",
    "https://127.0.0.1:3002",
    null,
  ]) {
    const headers = { host: "127.0.0.1:3002", "content-type": "application/json" };
    if (origin) {
      headers.origin = origin;
    }
    const response = await handleCatalogApproval(
      new Request("http://127.0.0.1:3002/api/admin/importados?action=approve", {
        method: "POST",
        headers,
        body: "{}",
      }),
      dependencies,
    );
    assert.equal(response.status, 403);
  }
  assert.equal(calls, 0);
  const response = await handleCatalogApproval(
    new Request("http://127.0.0.1:3002/api/admin/importados?action=preview", {
      method: "POST",
      headers: {
        host: "127.0.0.1:3002",
        origin: "http://127.0.0.1:3002",
        "content-type": "application/json",
      },
      body: "{}",
    }),
    dependencies,
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
});
test("el formulario convencional no puede eludir la aprobación de importados", async () => {
  const client = {
    async query(sql) {
      if (sql.includes("to_regclass")) {
        return { rows: [{ sources: "zuma.catalog_source_items", approvals: null }] };
      }
      return { rows: [{ id }] };
    },
  };
  await assert.rejects(
    () => assertImportedProductEditable(client, productId),
    (e) => e.code === "publication_invalid",
  );
});
test("plantilla conserva vacíos, ceros iniciales e historia; no aprueba por defecto", () => {
  const matrix = approvalSheetRows([reviewRecord(record())]);
  assert.equal(matrix[1][5], "00001");
  for (const column of [0, 9, 10, 11, 12, 13, 14, 15, 16]) {
    assert.equal(matrix[1][column], "");
  }
  assert.match(matrix[0].at(-1), /NO_VIGENTE/);
  assert.deepEqual(decodeApprovalCsv(encodeApprovalCsv(matrix)), matrix);
  assert.equal(parseApprovalSheet(matrix).rows.length, 0);
});
function completedSheet() {
  const m = approvalSheetRows([reviewRecord(record())]);
  Object.assign(m[1], {
    0: "SI",
    9: "60.00",
    10: "30.00",
    11: "stock",
    12: "2",
    13: "SI",
    14: "SI",
    15: "NO",
    16: "NO",
  });
  return m;
}
test("primera selección CSV: publicar una fila no aprueba ni completa las filas omitidas", () => {
  const matrix = completedSheet();
  matrix[1][16] = "SI";
  const omitted = approvalSheetRows([reviewRecord(record()), reviewRecord(record())]).slice(1);
  omitted[0][0] = "NO";
  matrix.push(...omitted);
  const before = structuredClone(matrix);
  const result = parseApprovalSheet(decodeApprovalCsv(encodeApprovalCsv(matrix)));
  assert.equal(result.errors.length, 0);
  assert.equal(result.skipped, 2);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].sourceId, matrix[1][1]);
  assert.equal(result.rows[0].publish, true);
  assert.equal(result.rows[0].activateTaxonomies, false);
  assert.deepEqual(matrix, before);
});
test("Excel/CSV convierte importes exactos y exige confirmaciones explícitas sin usar historia", () => {
  const m = completedSheet(),
    p = parseApprovalSheet(m);
  assert.equal(p.errors.length, 0);
  assert.equal(p.rows[0].variant.regularPriceCents, "6000");
  assert.equal(p.rows[0].commercialCode, "00001");
  for (const [column, value] of [
    [9, ""],
    [9, "=SUM(1;2)"],
    [10, ""],
    [12, ""],
    [13, "NO"],
    [14, ""],
    [15, ""],
    [16, ""],
  ]) {
    const bad = structuredClone(m);
    bad[1][column] = value;
    assert.equal(parseApprovalSheet(bad).errors.length, 1);
  }
});
test("CSV rechaza comillas incompletas, límites, fórmulas en entradas y neutraliza fórmulas exportadas", () => {
  assert.throws(() => decodeApprovalCsv('"incompleto'));
  assert.throws(() => decodeApprovalCsv("x".repeat(2000001)));
  assert.throws(() => parseApprovalSheet([["Cabecera incorrecta"], ["SI"]]));
  assert.match(encodeApprovalCsv([["=SUM(A1)"]]), /'=/);
  assert.deepEqual(decodeApprovalCsv(encodeApprovalCsv([['texto; con "comillas"\ny salto']])), [
    ['texto; con "comillas"\ny salto'],
  ]);
});
test("migración es aditiva, destino limitado y permisos inmutables mínimos", async () => {
  const sql = await readFile("src/db/migrations/0009_catalog_commercial_approvals.sql", "utf8");
  assert.equal(
    createHash("sha256").update(sql).digest("hex"),
    "9c63107a2d23c5bf729f0273ea26d69cacb00686be4a033e85a1b21d101e47f6",
  );
  assert.match(sql, /BEGIN;/);
  assert.match(sql, /COMMIT;/);
  assert.match(sql, /emdbwbiybqbotwdtlula/);
  assert.match(sql, /operation_id uuid NOT NULL UNIQUE/);
  assert.match(sql, /source_id uuid PRIMARY KEY/);
  assert.match(sql, /ON DELETE RESTRICT/);
  assert.match(sql, /GRANT INSERT\(/);
  assert.doesNotMatch(sql, /(?:DROP TABLE|ALTER TABLE|GRANT (?:UPDATE|DELETE|ALL))/);
});

test("nombres con tono conservan exactamente la identidad creada por el importador", () => {
  const raw = record();
  raw.evidence.specifications.variant = "Rosa sintético";
  raw.specifications = raw.evidence.specifications;
  raw.name = raw.evidence.name + " — Rosa sintético";
  raw.request_sha256 = digest(raw.evidence);
  assert.equal(reviewRecord(raw).issues.length, 0);
  raw.name = "Otro artículo";
  assert.equal(reviewRecord(raw).issues.length, 1);
});
test("dos aprobaciones concurrentes se serializan sin duplicar stock ni variantes (persistencia simulada)", async () => {
  for (const same of [true, false]) {
    const f = fixture();
    let tail = Promise.resolve();
    const pool = {
      async connect() {
        const before = tail;
        let unlock;
        tail = new Promise((resolve) => {
          unlock = resolve;
        });
        await before;
        return {
          query: f.client.query.bind(f.client),
          release() {
            f.client.release();
            unlock();
          },
        };
      },
    };
    const store = new CatalogApprovalRepository(pool),
      first = decision(),
      second = same ? first : { ...first, operationId: randomUUID() };
    const responses = await Promise.all([
      store.approve(access(), { rows: [first] }),
      store.approve(access(), { rows: [second] }),
    ]);
    assert.equal(responses[0].rows[0].state, "approved");
    assert.equal(responses[1].rows[0].state, same ? "reused" : "rejected");
    assert.equal(f.state().variants, 1);
    assert.equal(f.state().movements, 1);
    assert(
      f.calls.filter((c) => c.sql.includes("SELECT id FROM zuma.products WHERE id=$1 FOR UPDATE"))
        .length >= 2,
    );
  }
});
test("consulta y vista previa rechazan visitantes antes de adquirir una conexión", async () => {
  const f = fixture(),
    store = new CatalogApprovalRepository(f.pool);
  await assert.rejects(() => store.list(access({ denied: true }), {}));
  await assert.rejects(() => store.preview(access({ denied: true }), { rows: [decision()] }));
  assert.equal(f.calls.length, 0);
});
test("vista previa de un reintento confirmado permite recuperar el mismo resultado", async () => {
  const f = fixture(),
    store = new CatalogApprovalRepository(f.pool),
    input = decision();
  await store.approve(access(), { rows: [input] });
  const before = f.state().variants;
  assert.equal((await store.preview(access(), { rows: [input] })).rows.length, 1);
  assert.equal(f.state().variants, before);
});

test("contención devuelve busy controlado, revierte y no inicia escrituras ni reintentos", async () => {
  const f = fixture({ busy: true });
  const result = await new CatalogApprovalRepository(f.pool).approve(access(), {
    rows: [decision()],
  });
  assert.equal(result.rows[0].state, "rejected");
  assert.equal(result.rows[0].reason, "busy");
  assert.equal(f.state().variants, 0);
  assert.equal(f.state().rollbacks, 1);
  assert.equal(f.calls.filter((c) => c.sql === "BEGIN").length, 1);
});

test("NextRequest real acepta el origen numérico autorizado aunque su URL interna se normalice", async () => {
  let called = false;
  const request = new NextRequest("http://127.0.0.1:3002/api/admin/importados?action=preview", {
    method: "POST",
    headers: {
      host: "127.0.0.1:3002",
      origin: "http://127.0.0.1:3002",
      "content-type": "application/json",
    },
    body: "{}",
  });
  const response = await handleCatalogApproval(request, {
    enabled: true,
    origin: "http://127.0.0.1:3002",
    access: access(),
    preview: async () => {
      called = true;
      return { rows: [] };
    },
    approve: async () => {
      throw new Error("unexpected write");
    },
  });
  assert.equal(response.status, 200);
  assert.equal(called, true);
});
