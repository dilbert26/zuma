import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import {
  catalogSourceItemSchema,
  commercialSpecificationsSchema,
} from "../../src/schemas/catalog-import.ts";
import {
  canonical,
  digest,
  prepareSourceItems,
  sourceIdentity,
  sourceUuid,
} from "../../src/services/catalog/import-manifest.ts";
import { importSourceItem } from "../../src/services/catalog/import-batch.ts";
import {
  CatalogImportError,
  CatalogImportRepository,
} from "../../src/repositories/catalog-import.ts";

const hash = "a".repeat(64);
test("canonicalización rechaza valores que JSON convertiría silenciosamente", () => {
  for (const value of [undefined, Infinity, NaN, Symbol("sintético"), () => {}]) {
    assert.throws(() => canonical(value));
  }
});
test("repositorio real: sin fotografías completa borrador y evidencia en una sola transacción", async () => {
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push({ sql, values });
      if (sql.startsWith("SELECT user_id")) {
        return { rows: [{ user_id: "operador-sintetico" }], rowCount: 1 };
      }
      if (sql.includes("SELECT id,name FROM zuma.brands")) {
        return { rows: [{ id: sourceUuid("brands", "esika"), name: "Ésika" }] };
      }
      if (sql.includes("SELECT id,name FROM zuma.categories")) {
        return { rows: [{ id: sourceUuid("categories", "perfumes"), name: "Perfumes" }] };
      }
      return { rows: [], command: sql === "COMMIT" ? "COMMIT" : undefined };
    },
    release() {},
  };
  const repository = new CatalogImportRepository(
    { connect: async () => client },
    sourceUuid("batch", hash),
    "operador-sintetico",
    async () => {},
  );
  const claim = await repository.claim(fixture(), null);
  assert(claim.complete && claim.created && claim.photoId === null);
  const source = calls.find((c) => c.sql.startsWith("INSERT INTO zuma.catalog_source_items"));
  assert.equal(source.values[14], null);
  assert.equal(source.values[15], "imported");
  assert.equal(calls.filter((c) => c.sql === "BEGIN").length, 1);
  assert.equal(calls.filter((c) => c.sql === "COMMIT").length, 1);
  assert(
    !calls.some(
      (c) =>
        c.sql.includes("FOR SHARE") ||
        c.sql.includes("product_variants") ||
        c.sql.includes("inventory"),
    ),
  );
});
function fixture(overrides = {}) {
  return catalogSourceItemSchema.parse({
    brand: "esika",
    code: "00001",
    name: "Artículo sintético",
    category: "perfumes",
    description: "",
    specifications: {
      kind: "individual",
      saleUnit: "unit",
      netContent: { value: "50", unit: "ml" },
      additionalDeclaredContents: [],
      pieces: null,
      dimensions: null,
      presentation: "Eau de parfum",
      variant: null,
      family: null,
      subcategory: null,
      material: null,
      components: [],
    },
    sources: [
      { document: "esika_202618.pdf", documentSha256: hash, page: 1, originalSha256: hash },
    ],
    prices: [
      {
        currency: "BOB",
        campaign: "2026-18",
        page: 1,
        documentSha256: hash,
        regularCents: "30000",
        campaignCents: "14900",
        kind: "individual",
        basis: "per_item",
        minimumQuantity: null,
        conditions: null,
      },
    ],
    confidence: "high",
    review: {
      state: "verified",
      method: "visual-original-and-ocr",
      notes: "Datos sintéticos para pruebas, sin precio aprobado de Zuma.",
    },
    photo: null,
    ...overrides,
  });
}
for (const [unit, value] of [
  ["ml", "50"],
  ["L", "1"],
  ["g", "8"],
  ["kg", "0.5"],
]) {
  test("contenido separado de unidad de venta: " + unit, () => {
    const item = fixture();
    item.specifications.netContent = { unit, value };
    assert.equal(catalogSourceItemSchema.parse(item).specifications.saleUnit, "unit");
  });
}
test("cm se admite como dimensión y se rechaza como contenido", () => {
  const item = fixture();
  item.specifications.dimensions = { unit: "cm", asPrinted: "26 x 16 x 7 cm" };
  assert(catalogSourceItemSchema.safeParse(item).success);
  item.specifications.netContent = { unit: "cm", value: "26" };
  assert.equal(catalogSourceItemSchema.safeParse(item).success, false);
});
test("set mixto conserva componentes y no suma ml", () => {
  const spec = fixture().specifications;
  spec.kind = "set";
  spec.saleUnit = "set";
  spec.netContent = null;
  spec.pieces = 2;
  spec.components = [
    {
      name: "Perfume",
      code: null,
      quantity: 1,
      netContent: { value: "50", unit: "ml" },
      gift: false,
    },
    {
      name: "Crema",
      code: null,
      quantity: 1,
      netContent: { value: "130", unit: "ml" },
      gift: true,
    },
  ];
  assert(commercialSpecificationsSchema.safeParse(spec).success);
  spec.netContent = { value: "180", unit: "ml" };
  assert.equal(commercialSpecificationsSchema.safeParse(spec).success, false);
});
test("accesorios, pares y piezas no requieren contenido ficticio", () => {
  const spec = fixture().specifications;
  spec.netContent = null;
  spec.saleUnit = "pair";
  spec.pieces = 2;
  assert(commercialSpecificationsSchema.safeParse(spec).success);
});
test("código textual conserva ceros iniciales y rechaza números", () => {
  assert.equal(fixture().code, "00001");
  assert.equal(catalogSourceItemSchema.safeParse({ ...fixture(), code: 1 }).success, false);
});
test("precios de campaña no se convierten en precios de venta ni costos", () => {
  const item = fixture();
  assert(!("salePriceCents" in item));
  assert(!("acquisitionCostCents" in item));
  item.prices[0] = {
    ...item.prices[0],
    kind: "quantity",
    basis: "bundle_total",
    minimumQuantity: 2,
    campaignCents: "20500",
    conditions: "Dos por205",
  };
  assert.equal(catalogSourceItemSchema.parse(item).prices[0].campaignCents, "20500");
});
test("mismo nombre con códigos distintos no se fusiona", () => {
  assert.equal(prepareSourceItems([fixture(), fixture({ code: "00002" })]).items.length, 2);
});
test("diferentes presentaciones y tonos no se fusionan", () => {
  const other = fixture();
  other.specifications.variant = "Otro tono";
  assert.notEqual(sourceIdentity(other), sourceIdentity(fixture()));
  other.specifications.presentation = "Cologne";
  assert.equal(prepareSourceItems([fixture(), other]).items.length, 2);
});
test("consolidación completa ausencias solo desde el mismo código sin inventar", () => {
  const other = fixture();
  other.specifications.netContent = null;
  const r = prepareSourceItems([other, fixture()]);
  assert.equal(r.items.length, 1);
  assert.deepEqual(r.items[0].specifications.netContent, { value: "50", unit: "ml" });
  assert.equal(r.conflicts.length, 0);
});
test("un dato contradictorio bloquea y conserva todas las páginas", () => {
  const other = fixture();
  other.specifications.netContent = { value: "90", unit: "ml" };
  other.sources[0].page = 2;
  other.prices[0].page = 2;
  const r = prepareSourceItems([fixture(), other]);
  assert.equal(r.eligible.length, 0);
  assert.equal(r.conflicts.length, 1);
  assert.equal(r.items[0].sources.length, 2);
});
test("una aparición pendiente no queda aprobada por otra repetida", () => {
  const other = fixture();
  other.review.state = "pending";
  other.confidence = "medium";
  assert.equal(prepareSourceItems([fixture(), other]).eligible.length, 0);
});
test("fuentes de marca o página diferentes no se autorizan", () => {
  const other = fixture();
  other.sources[0].document = "cyzone_202618.pdf";
  assert.equal(catalogSourceItemSchema.safeParse(other).success, false);
  other.sources[0].document = "esika_202618.pdf";
  other.prices[0].page = 9;
  assert.equal(catalogSourceItemSchema.safeParse(other).success, false);
});
test("huella determinista exacta y UUID reproducible", () => {
  assert.equal(canonical({ b: 2, a: 1 }), canonical({ a: 1, b: 2 }));
  assert.notEqual(digest({ a: 1 }), digest({ a: "1" }));
  assert.equal(sourceUuid("photo", "x"), sourceUuid("photo", "x"));
  assert.notEqual(sourceUuid("photo", "x"), sourceUuid("product", "x"));
  assert.throws(() => digest({ secret: undefined }));
});

function memory() {
  const rows = new Map(),
    objects = new Map();
  let clock = 0,
    transaction = false,
    products = 0,
    photos = 0,
    fail = null;
  const store = {
    async claim(item, photo) {
      transaction = true;
      try {
        const id = sourceIdentity(item),
          old = rows.get(id);
        if (old) {
          if (old.request !== digest(item)) {
            throw new CatalogImportError("conflict");
          }
          if (old.complete) {
            return { ...old, complete: true };
          }
          if (old.until > clock) {
            throw new CatalogImportError("busy");
          }
          old.until = clock + 120000;
          return { ...old };
        }
        const row = {
          id,
          productId: sourceUuid("product", id),
          photoId: photo ? sourceUuid("photo", id) : null,
          key: photo
            ? `products/${sourceUuid("product", id)}/${sourceUuid("photo", id)}.webp`
            : null,
          lease: "synthetic-lease",
          complete: false,
          request: digest(item),
          until: clock + 120000,
        };
        rows.set(id, row);
        products++;
        if (photo) {
          photos++;
        }
        return { ...row };
      } finally {
        transaction = false;
      }
    },
    async complete(item, claim) {
      transaction = true;
      try {
        if (fail === "association") {
          fail = null;
          throw new Error("association_failed");
        }
        const row = rows.get(claim.id);
        assert.equal(row.request, digest(item));
        row.complete = true;
      } finally {
        transaction = false;
      }
    },
  };
  const storage = {
    async upload(key, bytes) {
      assert.equal(transaction, false);
      if (fail === "upload") {
        fail = null;
        throw new Error("upload_failed");
      }
      assert(!objects.has(key));
      objects.set(key, Buffer.from(bytes));
    },
    async verifyIfPresent(key, sha, bytes) {
      assert.equal(transaction, false);
      if (!objects.has(key)) {
        return false;
      }
      assert.equal(digestBytes(objects.get(key)), sha);
      assert.equal(objects.get(key).length, bytes);
      return true;
    },
    async verify(key, sha, bytes) {
      assert(await this.verifyIfPresent(key, sha, bytes));
    },
    async remove() {
      assert.fail("La importación no elimina objetos");
    },
  };
  return {
    store,
    storage,
    objects,
    rows,
    expire: () => {
      clock += 120001;
    },
    setFail: (v) => {
      fail = v;
    },
    counts: () => ({ products, photos, objects: objects.size }),
  };
}
const digestBytes = (bytes) => createHash("sha256").update(bytes).digest("hex");
function withPhoto() {
  const data = Buffer.from(
    "contenido sintético de transporte, validación de imagen probada por normalizePhoto",
  );
  const sha = digestBytes(data);
  const item = fixture({
    photo: {
      sourcePage: 1,
      originalSha256: hash,
      crop: [0, 0, 10, 10],
      sha256: sha,
      file: `esika/${sha}.webp`,
      associationVerified: true,
    },
  });
  return { item, photo: { data, sha256: sha, bytes: data.length, width: 10, height: 10 } };
}
test("borrador sin fotografía no asigna stock ni necesita Storage", async () => {
  const m = memory();
  assert.deepEqual(await importSourceItem(m.store, m.storage, fixture(), null), {
    created: true,
    photo: false,
  });
  assert.deepEqual(m.counts(), { products: 1, photos: 0, objects: 0 });
});
test("dos importaciones no duplican producto, fotografía ni objeto", async () => {
  const m = memory(),
    { item, photo } = withPhoto();
  await importSourceItem(m.store, m.storage, item, photo);
  assert.equal((await importSourceItem(m.store, m.storage, item, photo)).created, false);
  assert.deepEqual(m.counts(), { products: 1, photos: 1, objects: 1 });
});
for (const failure of ["upload", "association"]) {
  test("recuperación durable tras fallo de " + failure, async () => {
    const m = memory(),
      { item, photo } = withPhoto();
    m.setFail(failure);
    await assert.rejects(() => importSourceItem(m.store, m.storage, item, photo));
    assert.equal([...m.rows.values()][0].complete, false);
    m.expire();
    await importSourceItem(m.store, m.storage, item, photo);
    assert.deepEqual(m.counts(), { products: 1, photos: 1, objects: 1 });
  });
}
test("concurrencia serializa el artículo sin bloquear Storage con transacción", async () => {
  const m = memory(),
    { item, photo } = withPhoto();
  const results = await Promise.allSettled([
    importSourceItem(m.store, m.storage, item, photo),
    importSourceItem(m.store, m.storage, item, photo),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.deepEqual(m.counts(), { products: 1, photos: 1, objects: 1 });
});
test("reintento con datos diferentes se bloquea antes de Storage", async () => {
  const m = memory(),
    { item, photo } = withPhoto();
  await importSourceItem(m.store, m.storage, item, photo);
  await assert.rejects(() =>
    importSourceItem(m.store, m.storage, { ...item, name: "Nombre cambiado" }, photo),
  );
  assert.deepEqual(m.counts(), { products: 1, photos: 1, objects: 1 });
});
test("foto modificada, ausencia de evidencia y revisión pendiente se rechazan antes de escribir", async () => {
  const m = memory(),
    { item, photo } = withPhoto();
  await assert.rejects(() =>
    importSourceItem(m.store, m.storage, item, { ...photo, data: Buffer.from("alterada") }),
  );
  await assert.rejects(() => importSourceItem(m.store, m.storage, item, null));
  item.review.state = "pending";
  await assert.rejects(() => importSourceItem(m.store, m.storage, item, photo));
  assert.equal(m.counts().products, 0);
});
test("migración es aditiva, permisos acotados y evidencia inmutable para runtime", async () => {
  const sql = await readFile(
    new URL("../../src/db/migrations/0008_catalog_sources.sql", import.meta.url),
    "utf8",
  );
  assert(!/DROP|TRUNCATE|ALTER TABLE|GRANT ALL/i.test(sql));
  assert.match(sql, /GRANT UPDATE \(state,lease_id,lease_until,updated_at\)/);
  assert.match(sql, /REFERENCES zuma\.admin_identity\(user_id\)/);
  assert.match(sql, /source_content_pair/);
  assert.match(sql, /source_set_not_aggregate/);
  assert(!/GRANT DELETE/.test(sql));
  assert(!/COMMENT ON SCHEMA/.test(sql));
});
test("336 páginas y sus fuentes están completas; muestras monetarias/unidades no se confunden", async () => {
  const directory = new URL("../../data/catalogs/c18-2026/", import.meta.url),
    pages = JSON.parse(await readFile(new URL("page-review.json", directory), "utf8"));
  assert.equal(pages.length, 336);
  assert(pages.every((p) => p.visualReview));
  for (const [brand, count] of [
    ["esika", 160],
    ["cyzone", 100],
    ["lbel", 76],
  ]) {
    assert.equal(pages.filter((p) => p.brand === brand).length, count);
  }
  const esika = prepareSourceItems(
    JSON.parse(await readFile(new URL("esika-observations.json", directory), "utf8")),
  ).items;
  assert.deepEqual(esika.find((i) => i.code === "19701").specifications.netContent, {
    value: "1",
    unit: "L",
  });
  assert.equal(esika.find((i) => i.code === "35240").specifications.saleUnit, "pair");
  assert.equal(
    esika.find((i) => i.code === "08290").prices.find((p) => p.kind === "quantity").basis,
    "bundle_total",
  );
  assert.equal(
    esika.find((i) => i.code === "07208").prices.every((p) => p.campaignCents === null),
    true,
  );
});
