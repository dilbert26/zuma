import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, lstat } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { ROOT, OUTPUT, loadInventory } from "./prepare-inventory.mjs";
import {
  sha,
  configuration,
  connectAdministrative,
  verifyDestination,
  verifyStorage,
  snapshot,
} from "./development-target.mjs";
import { digest, sourceIdentity, sourceUuid } from "../../src/services/catalog/import-manifest.ts";
import {
  supplementalPhotoPlanSchema,
  photoReviewIssuesSchema,
  supplementPhoto,
} from "../../src/services/catalog/supplement-photos.ts";
import { normalizePhoto } from "../../src/services/administration/photo-content.ts";
import { loadProductStorage } from "../../src/lib/product-storage.ts";
import { CatalogImportRepository } from "../../src/repositories/catalog-import.ts";
import { CatalogPhotoBatchRepository } from "../../src/repositories/catalog-photo-batch.ts";
import { cropCatalogPhoto } from "../../src/services/catalog/photo-crop.ts";
import { PHOTO_BASE, PHOTO_BUCKET } from "../../src/schemas/product-photos.ts";
import { approvedMigrationSource } from "./approval-contract.mjs";

const [mode, batchNumber, expectedSha, scope] = process.argv.slice(2);
let client,
  pool,
  phase = "local_prepare";
try {
  assert(process.env.ZUMA_ENVIRONMENT !== "production" && !process.env.VERCEL, "development_only");
  assert(["--prepare", "--apply"].includes(mode) && /^\d{3}$/.test(batchNumber));
  assert(scope === undefined || scope === "--provisional-missing");
  assert(process.argv.length <= 6);
  const inventory = await loadInventory();
  const issues = photoReviewIssuesSchema.parse(
    JSON.parse(
      await readFile(
        path.join(ROOT, "data/catalogs/c18-2026/photo-batches/review-issues.json"),
        "utf8",
      ),
    ),
  );
  const plan = supplementalPhotoPlanSchema.parse(
    JSON.parse(
      await readFile(
        path.join(ROOT, `data/catalogs/c18-2026/photo-batches/${batchNumber}.json`),
        "utf8",
      ),
    ),
  );
  assert.equal(plan.baseManifestSha256, inventory.manifestSha256);
  const directory = path.join(OUTPUT, "photo-batches", batchNumber);
  await mkdir(directory, { recursive: true });
  const photos = [];
  for (const entry of plan.entries.filter((e) => e.status === "approved")) {
    assert(
      !issues.some((i) => i.brand === entry.brand && i.code === entry.code && i.blocksPhoto),
      "source_identity_requires_review",
    );
    const matches = inventory.items.filter((i) => i.brand === entry.brand && i.code === entry.code);
    assert(
      matches.length === 1 && matches[0].review.state === "verified" && matches[0].photo === null,
    );
    const item = matches[0];
    assert(item.sources.some((s) => s.page === (entry.identityPage ?? entry.page)));
    if (!item.sources.some((s) => s.page === entry.page)) {
      assert(entry.identityPage && entry.note);
    }
    const page = inventory.pages.find((p) => p.brand === entry.brand && p.page === entry.page);
    const original = path.join(
      ROOT,
      `tmp/pdfs/c18-2026-originals/${entry.brand}/page-${String(entry.page).padStart(3, "0")}.jpeg`,
    );
    const stat = await lstat(original);
    assert(stat.isFile() && !stat.isSymbolicLink() && stat.size < 10_000_000);
    const originalBytes = await readFile(original);
    assert.equal(sha(originalBytes), page.originalSha256);
    const normalized = await normalizePhoto(
      await cropCatalogPhoto(originalBytes, entry.crop, entry.polygon),
      "image/png",
    );
    const file = normalized.sha256 + ".webp";
    try {
      await writeFile(path.join(directory, file), normalized.data, { flag: "wx" });
    } catch (error) {
      assert(
        error.code === "EEXIST" &&
          sha(await readFile(path.join(directory, file))) === normalized.sha256,
      );
    }
    photos.push({
      ...entry,
      originalSha256: page.originalSha256,
      sha256: normalized.sha256,
      bytes: normalized.bytes,
      width: normalized.width,
      height: normalized.height,
      file,
      productId: sourceUuid("product", sourceIdentity(item)),
      item,
    });
  }
  assert(photos.length > 0);
  assert.equal(
    new Set(photos.map((p) => p.sha256)).size,
    photos.length,
    "duplicate_image_requires_review",
  );
  const manifest = {
      plan,
      photos: photos.map((p) => {
        const metadata = { ...p };
        delete metadata.item;
        return metadata;
      }),
    },
    manifestSha256 = digest(manifest);
  await writeFile(
    path.join(directory, "manifest.json"),
    JSON.stringify({ manifestSha256, ...manifest }, null, 2) + "\n",
  );
  if (mode === "--prepare") {
    console.log(JSON.stringify({ code: 0, batchNumber, approved: photos.length, manifestSha256 }));
  } else {
    assert.equal(expectedSha, manifestSha256);
    assert(inventory.sources.rightsConfirmedByOwner === true);
    await approvedMigrationSource();
    phase = "readonly_preflight";
    client = await connectAdministrative();
    await client.query("BEGIN READ ONLY");
    const before = await snapshot(client),
      storageBefore = await verifyStorage(client);
    assert(
      BigInt(storageBefore.usage.bytes) + photos.reduce((sum, p) => sum + BigInt(p.bytes), 0n) <
        1_000_000_000n,
    );
    const actors = (await client.query("SELECT user_id FROM zuma.admin_identity WHERE enabled"))
      .rows;
    assert.equal(actors.length, 1);
    const actor = actors[0].user_id;
    const ids = photos.map((p) => p.productId);
    const duplicateImages = (
      await client.query(
        "SELECT sha256,product_id FROM zuma.product_photos WHERE sha256=ANY($1::text[])",
        [photos.map((p) => p.sha256)],
      )
    ).rows;
    assert(
      duplicateImages.every((row) =>
        photos.some((p) => p.sha256 === row.sha256 && p.productId === row.product_id),
      ),
      "duplicate_image_requires_review",
    );
    const productBefore = (
      await client.query(
        "SELECT id,encode(sha256(convert_to((to_jsonb(p)-'primary_image_url'-'primary_image_alt')::text,'UTF8')),'hex') AS immutable FROM zuma.products p WHERE id=ANY($1::uuid[]) ORDER BY id",
        [ids],
      )
    ).rows;
    assert.equal(productBefore.length, photos.length);
    const imageReferences = (
      await client.query(
        "SELECT id,status,primary_image_url,primary_image_alt FROM zuma.products WHERE id=ANY($1::uuid[]) ORDER BY id",
        [ids],
      )
    ).rows;
    // Respaldo previo a cada intento, incluidas las repeticiones. Sin contenido privado.
    await writeFile(
      path.join(directory, `backup-${Date.now()}.json`),
      JSON.stringify(
        { manifestSha256, before, storageBefore, productBefore, imageReferences },
        null,
        2,
      ) + "\n",
      { flag: "wx", mode: 0o600 },
    );
    await client.query("COMMIT");
    await client.end();
    client = null;
    phase = "associate";
    pool = new pg.Pool({ ...(await configuration(false)), max: 2 });
    pool.on("error", () => {});
    const batchId = sourceUuid("photo-batch", manifestSha256);
    const base = new CatalogImportRepository(pool, batchId, actor, (c) =>
      verifyDestination(c, "zuma_app"),
    );
    await base.batch(manifestSha256, inventory.sources.documents);
    const store = new CatalogPhotoBatchRepository(
        pool,
        actor,
        batchId,
        (c) => verifyDestination(c, "zuma_app"),
        scope === "--provisional-missing",
      ),
      storage = await loadProductStorage(ROOT),
      results = [];
    for (const p of photos) {
      const data = await readFile(path.join(directory, p.file));
      const result = await supplementPhoto(store, storage, p.item, {
        data,
        sha256: p.sha256,
        bytes: p.bytes,
        width: p.width,
        height: p.height,
      });
      results.push({ brand: p.brand, code: p.code, ...result });
      await writeFile(
        path.join(directory, "progress.json"),
        JSON.stringify({ manifestSha256, results }, null, 2) + "\n",
      );
      console.log(JSON.stringify({ completed: results.length, total: photos.length }));
    }
    await pool.end();
    pool = null;
    phase = "independent_verification";
    client = await connectAdministrative();
    await client.query("BEGIN READ ONLY");
    const after = await snapshot(client),
      storageAfter = await verifyStorage(client);
    for (const [table, entry] of Object.entries(before)) {
      assert.equal(after[table].structure, entry.structure);
      if (!["products", "product_photos", "catalog_import_batches"].includes(table)) {
        assert.deepEqual(after[table], entry);
      } else if (table !== "products") {
        for (const row of entry.rows) {
          assert(after[table].rows.some((r) => r.hash === row.hash && r.copies >= row.copies));
        }
      }
    }
    const immutable = (
      await client.query(
        "SELECT id,encode(sha256(convert_to((to_jsonb(p)-'primary_image_url'-'primary_image_alt')::text,'UTF8')),'hex') AS immutable FROM zuma.products p WHERE id=ANY($1::uuid[]) ORDER BY id",
        [ids],
      )
    ).rows;
    assert.deepEqual(immutable, productBefore);
    assert.equal(after.products.count, before.products.count);
    // Productos ajenos: comparar las huellas exactas de todas sus filas.
    const unchanged = await client.query(
      "SELECT count(*)::int AS count FROM zuma.products WHERE id<>ALL($1::uuid[]) AND encode(sha256(convert_to(to_jsonb(products)::text,'UTF8')),'hex')=ANY($2::text[])",
      [ids, before.products.rows.map((r) => r.hash)],
    );
    assert.equal(unchanged.rows[0].count, before.products.count - ids.length);
    assert.deepEqual(storageAfter.bucket, storageBefore.bucket);
    assert.equal(storageAfter.policySha256, storageBefore.policySha256);
    const associated = (
      await client.query(
        "SELECT s.brand,count(*)::int AS products,count(*) FILTER(WHERE f.state='attached' AND f.position=0 AND p.primary_image_url=$2||f.object_key)::int AS consistent FROM zuma.catalog_source_items s JOIN zuma.products p ON p.id=s.product_id JOIN zuma.product_photos f ON f.product_id=p.id WHERE p.id=ANY($1::uuid[]) GROUP BY s.brand ORDER BY s.brand",
        [ids, `${PHOTO_BASE}/object/public/${PHOTO_BUCKET}/`],
      )
    ).rows;
    assert.equal(
      associated.reduce((n, r) => n + r.consistent, 0),
      photos.length,
    );
    await client.query("COMMIT");
    const report = {
      code: 0,
      batchNumber,
      manifestSha256,
      associated,
      created: results.filter((r) => r.created).length,
      reused: results.filter((r) => !r.created).length,
      objectsAdded: storageAfter.usage.objects - storageBefore.usage.objects,
      documentalEvidenceIntact: true,
      pricesVariantsStockIntact: true,
      otherProductsIntact: true,
      results,
    };
    await writeFile(
      path.join(directory, report.created ? "applied.json" : "repeated.json"),
      JSON.stringify(report, null, 2) + "\n",
    );
    console.log(JSON.stringify({ ...report, results: undefined }));
  }
} catch {
  console.error(JSON.stringify({ code: 2, phase, reason: "photo_batch_incomplete" }));
  process.exitCode = 2;
} finally {
  if (pool) {
    await pool.end().catch(() => {});
  }
  if (client) {
    await client.end().catch(() => {});
  }
}
