import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import sharp from "sharp";
import { cropCatalogPhoto } from "../../src/services/catalog/photo-crop.ts";
import { CatalogPhotoBatchRepository } from "../../src/repositories/catalog-photo-batch.ts";
import { digest, sourceIdentity, sourceUuid } from "../../src/services/catalog/import-manifest.ts";
import {
  supplementPhoto,
  supplementalPhotoPlanSchema,
  photoReviewIssuesSchema,
} from "../../src/services/catalog/supplement-photos.ts";
import { photoUrl } from "../../src/schemas/product-photos.ts";
import {
  PROVISIONAL_PLACEHOLDER_KEY,
  PROVISIONAL_PURPOSE,
} from "../../src/config/provisional-catalog.ts";

const data = Buffer.from("imagen sintética de prueba"),
  hash = createHash("sha256").update(data).digest("hex");
const photo = { data, sha256: hash, bytes: data.length, width: 10, height: 10 };
const item = { review: { state: "verified" }, confidence: "high" };
function sqlFixture({
  foreign = false,
  failProduct = false,
  provisional = false,
  enabled = provisional,
  approvalPatch = {},
  proofPatch = {},
  image = provisional ? photoUrl(PROVISIONAL_PLACEHOLDER_KEY) : null,
  productPatch = {},
} = {}) {
  const source = {
    ...item,
    brand: "esika",
    name: "Artículo sintético",
    category: "perfumes",
    code: "00001",
    specifications: { presentation: null, variant: null },
  };
  const productId = sourceUuid("product", sourceIdentity(source));
  let rows = [],
    primary = image,
    saved,
    transaction = false,
    released = 0;
  const calls = [];
  const client = {
    async query(sql, values) {
      calls.push(sql);
      if (sql === "BEGIN") {
        transaction = true;
        saved = structuredClone({ rows, primary });
      }
      if (sql === "COMMIT") {
        transaction = false;
        return { command: "COMMIT" };
      }
      if (sql === "ROLLBACK") {
        ({ rows, primary } = saved);
        transaction = false;
      }
      if (sql.startsWith("SELECT s.request_sha256")) {
        return {
          rows: [
            {
              request_sha256: digest(source),
              evidence: source,
              product_id: productId,
              state: "imported",
              operator_id: foreign ? "otro" : "sintetico",
            },
          ],
        };
      }
      if (sql.startsWith("SELECT user_id")) {
        return { rows: [{ user_id: "sintetico" }] };
      }
      if (sql.startsWith("SELECT operator_id")) {
        return { rows: [{ operator_id: "sintetico" }] };
      }
      if (sql.startsWith("SELECT status")) {
        return {
          rows: [
            {
              status: provisional ? "published" : "draft",
              primary_image_url: primary,
              name: source.name,
              brand_slug: source.brand,
              category_slug: source.category,
              ...productPatch,
            },
          ],
        };
      }
      if (sql.startsWith("SELECT a.administrator_id")) {
        return {
          rows: [
            {
              administrator_id: "sintetico",
              sku: "ZUMA-TEST-ESIKA-00001",
              ...approvalPatch,
              decision: {
                publish: true,
                provisional: {
                  purpose: PROVISIONAL_PURPOSE,
                  projectRef: "emdbwbiybqbotwdtlula",
                  commercialApproval: false,
                  stockSimulated: true,
                  genericImage: true,
                  ...proofPatch,
                },
              },
            },
          ],
        };
      }
      if (sql.startsWith("SELECT id,administrator_id")) {
        return { rows };
      }
      if (sql.startsWith("INSERT INTO zuma.product_photos")) {
        const [id, , administrator_id, object_key, sha256, bytes, width, height] = values;
        rows = [
          {
            id,
            administrator_id,
            object_key,
            sha256,
            bytes,
            width,
            height,
            state: "pending",
            position: null,
          },
        ];
      }
      if (sql.startsWith("UPDATE zuma.product_photos")) {
        rows[0].state = "attached";
        rows[0].position = 0;
      }
      if (sql.startsWith("UPDATE zuma.products")) {
        if (failProduct) {
          throw new Error("fallo sintético");
        }
        primary = values[1];
      }
      return { rows: [] };
    },
    release() {
      released++;
    },
  };
  return {
    source,
    calls,
    state: () => ({ rows, primary, transaction, released }),
    repository: new CatalogPhotoBatchRepository(
      { connect: async () => client },
      "sintetico",
      sourceUuid("batch", hash),
      async () => {
        assert(transaction);
      },
      enabled,
    ),
  };
}
test("repositorio SQL: reserva y asociación usan transacciones breves independientes", async () => {
  const f = sqlFixture();
  const claim = await f.repository.reserve(f.source, photo);
  assert(!f.state().transaction && f.state().rows[0].state === "pending");
  assert(await f.repository.attach(f.source, photo, claim));
  assert(!f.state().transaction && f.state().rows[0].state === "attached");
  assert.equal(f.calls.filter((s) => s === "COMMIT").length, 2);
  assert.equal(f.state().released, 2);
});

for (const patch of [
  { name: "Producto distinto" },
  { brand_slug: "lbel" },
  { category_slug: "joyeria" },
]) {
  test(`identidad operativa modificada bloquea el lote: ${Object.keys(patch)[0]}`, async () => {
    const f = sqlFixture({ provisional: true, productPatch: patch });
    await assert.rejects(() => f.repository.reserve(f.source, photo));
    assert(!f.calls.some((s) => s.startsWith("INSERT INTO")));
    assert(f.calls.includes("ROLLBACK"));
  });
}

test("publicado provisional: reemplaza solo el marcador compartido y repetir no duplica", async () => {
  const f = sqlFixture({ provisional: true });
  const first = await f.repository.reserve(f.source, photo);
  assert(!f.state().transaction);
  assert(await f.repository.attach(f.source, photo, first));
  const repeated = await f.repository.reserve(f.source, photo);
  assert.equal(await f.repository.attach(f.source, photo, repeated), false);
  assert.equal(f.state().rows.length, 1);
  assert.equal(f.calls.filter((s) => s.startsWith("INSERT INTO")).length, 1);
});
for (const [name, options] of [
  ["modo no autorizado", { enabled: false }],
  ["imagen manual", { image: "https://example.test/foto-propia.webp" }],
  ["otro proyecto", { proofPatch: { projectRef: "otro" } }],
  ["aprobación comercial real", { proofPatch: { commercialApproval: true } }],
  ["stock no simulado", { proofPatch: { stockSimulated: false } }],
  ["fotografía ya aprobada", { proofPatch: { genericImage: false } }],
  ["campaña ajena", { proofPatch: { purpose: "otra" } }],
  ["SKU comercial", { approvalPatch: { sku: "REAL-00001" } }],
  ["administrador ajeno", { approvalPatch: { administrator_id: "otro" } }],
]) {
  test(`provisional: bloquea ${name} antes de insertar`, async () => {
    const f = sqlFixture({ provisional: true, ...options });
    await assert.rejects(() => f.repository.reserve(f.source, photo));
    assert.equal(f.state().rows.length, 0);
    assert(f.calls.includes("ROLLBACK"));
  });
}
test("repositorio SQL: administrador ajeno bloquea con rollback antes de insertar", async () => {
  const f = sqlFixture({ foreign: true });
  await assert.rejects(() => f.repository.reserve(f.source, photo));
  assert(f.calls.includes("ROLLBACK") && !f.calls.some((s) => s.startsWith("INSERT")));
  assert.equal(f.state().released, 1);
});
test("repositorio SQL: fallo al actualizar principal revierte la asociación y conserva pendiente", async () => {
  const f = sqlFixture({ failProduct: true });
  const claim = await f.repository.reserve(f.source, photo);
  await assert.rejects(() => f.repository.attach(f.source, photo, claim));
  assert.equal(f.state().rows[0].state, "pending");
  assert.equal(f.state().primary, null);
  assert(!f.state().transaction && f.calls.includes("ROLLBACK"));
});
test("lotes revisados: identidad única, sin candidatos ni asociaciones bloqueadas", async () => {
  const directory = new URL("../../data/catalogs/c18-2026/photo-batches/", import.meta.url);
  const issues = photoReviewIssuesSchema.parse(
    JSON.parse(await readFile(new URL("review-issues.json", directory), "utf8")),
  );
  const approved = new Set();
  for (const file of (await readdir(directory)).filter((f) => /^\d{3}\.json$/.test(f))) {
    const plan = supplementalPhotoPlanSchema.parse(
      JSON.parse(await readFile(new URL(file, directory), "utf8")),
    );
    for (const entry of plan.entries) {
      assert.notEqual(entry.status, "candidate");
      if (entry.status !== "approved") {
        continue;
      }
      const identity = entry.brand + ":" + entry.code;
      assert(!approved.has(identity));
      assert(!issues.some((i) => i.brand === entry.brand && i.code === entry.code));
      approved.add(identity);
    }
  }
  assert(approved.size > 0);
});
test("incidencias documentales conservan ceros y bloquean fotografía y conversión", () => {
  const issue = {
    brand: "lbel",
    code: "20352",
    observedCode: "00352",
    page: 37,
    kind: "commercial_code_conflict",
    blocksPhoto: true,
    blocksCommercialConversion: true,
    note: "Código discrepante pendiente de revisión trazable.",
  };
  assert.equal(photoReviewIssuesSchema.parse([issue])[0].observedCode, "00352");
  assert(!photoReviewIssuesSchema.safeParse([{ ...issue, blocksPhoto: false }]).success);
  assert(!photoReviewIssuesSchema.safeParse([{ ...issue, observedCode: 352 }]).success);
});
test("recorte con máscara conserva exactamente los píxeles interiores, sin reconstrucción", async () => {
  const original = await sharp({
    create: { width: 20, height: 20, channels: 3, background: { r: 120, g: 70, b: 30 } },
  })
    .png()
    .toBuffer();
  const result = await cropCatalogPhoto(
    original,
    [0, 0, 20, 20],
    [
      [0, 0],
      [20, 0],
      [0, 20],
    ],
  );
  const { data, info } = await sharp(result).raw().toBuffer({ resolveWithObject: true });
  const inside = (2 * info.width + 2) * 4,
    outside = (18 * info.width + 18) * 4;
  assert.deepEqual([...data.subarray(inside, inside + 4)], [120, 70, 30, 255]);
  assert.equal(data[outside + 3], 0);
  await assert.rejects(() =>
    cropCatalogPhoto(
      original,
      [0, 0, 20, 20],
      [
        [0, 0],
        [21, 0],
        [0, 20],
      ],
    ),
  );
  await assert.rejects(() => cropCatalogPhoto(original, [0, 0, 99999, 20]));
});
function mock({
  uploadUncertain = false,
  attachFails = false,
  foreign = false,
  corrupt = false,
} = {}) {
  let object = false,
    attached = false,
    uploads = 0,
    rows = 0,
    transaction = false;
  return {
    store: {
      async reserve() {
        transaction = true;
        try {
          if (foreign) {
            throw Error("conflict");
          }
          rows = 1;
          return { key: "synthetic", photoId: "synthetic", productId: "synthetic", attached };
        } finally {
          transaction = false;
        }
      },
      async attach() {
        transaction = true;
        try {
          if (attachFails) {
            throw Error("interrupted");
          }
          const created = !attached;
          attached = true;
          return created;
        } finally {
          transaction = false;
        }
      },
    },
    storage: {
      async verifyIfPresent() {
        assert(!transaction);
        if (corrupt && object) {
          throw Error("hash_mismatch");
        }
        return object;
      },
      async verify() {
        assert(!transaction);
        assert(object);
        if (corrupt) {
          throw Error("hash_mismatch");
        }
      },
      async upload() {
        assert(!transaction);
        uploads++;
        object = true;
        if (uploadUncertain) {
          throw Error("response_lost");
        }
      },
      async remove() {
        throw Error("No está autorizado borrar objetos");
      },
    },
    state: () => ({ object, attached, uploads, rows }),
    recover() {
      attachFails = false;
    },
    loseObject() {
      object = false;
    },
  };
}
test("fotografía suplementaria: asocia con I/O fuera de transacción y sin crear productos", async () => {
  const m = mock();
  assert((await supplementPhoto(m.store, m.storage, item, photo)).created);
  assert.deepEqual(m.state(), { object: true, attached: true, uploads: 1, rows: 1 });
});
test("repetición: no duplica filas, objetos ni altera la evidencia", async () => {
  const m = mock();
  await supplementPhoto(m.store, m.storage, item, photo);
  assert.equal((await supplementPhoto(m.store, m.storage, item, photo)).created, false);
  assert.equal(m.state().uploads, 1);
});
test("POST incierto se reconcilia mediante lectura, sin repetir la subida", async () => {
  const m = mock({ uploadUncertain: true });
  await supplementPhoto(m.store, m.storage, item, photo);
  assert.equal(m.state().uploads, 1);
  assert(m.state().attached);
});
test("fallo de asociación conserva el objeto registrado y permite recuperación", async () => {
  const m = mock({ attachFails: true });
  await assert.rejects(() => supplementPhoto(m.store, m.storage, item, photo));
  assert(m.state().object && !m.state().attached);
  m.recover();
  await supplementPhoto(m.store, m.storage, item, photo);
  assert.equal(m.state().uploads, 1);
});
test("un producto ajeno o con fotografía manual bloquea antes de Storage", async () => {
  const m = mock({ foreign: true });
  await assert.rejects(() => supplementPhoto(m.store, m.storage, item, photo));
  assert.deepEqual(m.state(), { object: false, attached: false, uploads: 0, rows: 0 });
});
test("objeto asociado desaparecido o alterado bloquea sin sobrescribir", async () => {
  const m = mock();
  await supplementPhoto(m.store, m.storage, item, photo);
  m.loseObject();
  await assert.rejects(() => supplementPhoto(m.store, m.storage, item, photo));
  assert.equal(m.state().uploads, 1);
  const corrupt = mock({ corrupt: true });
  await assert.rejects(() => supplementPhoto(corrupt.store, corrupt.storage, item, photo));
  assert(!corrupt.state().attached);
});
test("bytes cambiados y revisión pendiente bloquean antes de crear una fila", async () => {
  const m = mock();
  await assert.rejects(() =>
    supplementPhoto(m.store, m.storage, item, { ...photo, data: Buffer.from("alterada") }),
  );
  await assert.rejects(() =>
    supplementPhoto(m.store, m.storage, { ...item, review: { state: "pending" } }, photo),
  );
  assert.equal(m.state().rows, 0);
});
test("planes: códigos exactos, sin duplicados y decisión visual justificada", () => {
  const entry = {
    brand: "esika",
    code: "00001",
    page: 1,
    crop: [0, 0, 10, 20],
    status: "approved",
    note: "Envase comprobado visualmente.",
  };
  const plan = { campaign: "2026-18", baseManifestSha256: hash, entries: [entry] };
  assert.equal(supplementalPhotoPlanSchema.parse(plan).entries[0].code, "00001");
  assert(!supplementalPhotoPlanSchema.safeParse({ ...plan, entries: [entry, entry] }).success);
  assert(
    !supplementalPhotoPlanSchema.safeParse({ ...plan, entries: [{ ...entry, note: undefined }] })
      .success,
  );
  assert(
    !supplementalPhotoPlanSchema.safeParse({
      ...plan,
      entries: [{ ...entry, crop: [-1, 0, 10, 20] }],
    }).success,
  );
});
test("repositorio: no modifica fuentes, variantes, precios ni inventario; solo principal", async () => {
  const source = await readFile(
    new URL("../../src/repositories/catalog-photo-batch.ts", import.meta.url),
    "utf8",
  );
  assert(
    !/UPDATE zuma\.(catalog_source_items|product_variants|inventory)|DELETE|TRUNCATE|ALTER|INSERT INTO zuma\.products/.test(
      source,
    ),
  );
  assert.match(source, /product\.primary_image_url/);
  assert.match(source, /source\.request_sha256/);
  assert.match(source, /source\.operator_id/);
});
