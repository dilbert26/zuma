import assert from "node:assert/strict";
import path from "node:path";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { ROOT, OUTPUT, loadInventory } from "./prepare-inventory.mjs";
import { connectAdministrative, verifyStorage, PROJECT } from "./development-target.mjs";
import { digest, sourceIdentity, sourceUuid } from "../../src/services/catalog/import-manifest.ts";
import { photoUrl } from "../../src/schemas/product-photos.ts";
import { photoReviewIssuesSchema } from "../../src/services/catalog/supplement-photos.ts";

// Auditoría independiente de solo lectura. No importa ni repara registros.
let client;
const escape = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const csv = (v) =>
  '"' +
  String(/^[=+@\-\t\r]/.test(String(v ?? "")) ? "'" + v : (v ?? "")).replaceAll('"', '""') +
  '"';
try {
  assert(!process.env.VERCEL && process.env.ZUMA_ENVIRONMENT !== "production");
  assert.equal(process.argv.length, 2);
  const inventory = await loadInventory();
  const directory = path.join(ROOT, "data/catalogs/c18-2026/photo-batches");
  const issues = photoReviewIssuesSchema.parse(
    JSON.parse(await readFile(path.join(directory, "review-issues.json"), "utf8")),
  );
  const plans = [];
  const prepared = new Map();
  const rejected = new Map();
  for (const file of (await readdir(directory)).filter((f) => /^\d{3}\.json$/.test(f)).sort()) {
    const plan = JSON.parse(await readFile(path.join(directory, file), "utf8"));
    assert.equal(plan.baseManifestSha256, inventory.manifestSha256);
    const number = file.slice(0, 3);
    const manifest = JSON.parse(
      await readFile(path.join(OUTPUT, "photo-batches", number, "manifest.json"), "utf8"),
    );
    const { manifestSha256, ...body } = manifest;
    assert.equal(digest(body), manifestSha256);
    assert.deepEqual(body.plan, plan);
    const applied = JSON.parse(
      await readFile(path.join(OUTPUT, "photo-batches", number, "applied.json"), "utf8"),
    );
    assert(applied.code === 0 && applied.manifestSha256 === manifestSha256);
    plans.push({ number, manifestSha256, created: applied.created });
    for (const photo of manifest.photos) {
      const key = photo.brand + ":" + photo.code;
      assert(!prepared.has(key), "duplicate_reference_across_batches");
      prepared.set(key, { ...photo, batch: number });
    }
    for (const entry of plan.entries.filter((e) => e.status === "rejected")) {
      rejected.set(entry.brand + ":" + entry.code, entry.note);
    }
  }
  client = await connectAdministrative();
  await client.query("BEGIN READ ONLY");
  const storage = await verifyStorage(client);
  const sources = (
    await client.query(
      `SELECT s.id,s.brand,s.commercial_code,s.product_id,s.state,s.request_sha256,s.evidence,
      p.status,p.primary_image_url,b.is_active AS brand_active,c.is_active AS category_active,
      (SELECT count(*)::int FROM zuma.product_variants v WHERE v.product_id=p.id) AS variants
      FROM zuma.catalog_source_items s JOIN zuma.products p ON p.id=s.product_id
      JOIN zuma.brands b ON b.id=p.brand_id JOIN zuma.categories c ON c.id=p.category_id
      ORDER BY s.brand,s.commercial_code,s.id`,
    )
  ).rows;
  const photos = (
    await client.query(
      `SELECT f.id,f.product_id,f.object_key,f.sha256,f.bytes::text,f.width,f.height,f.state,f.position
      FROM zuma.product_photos f JOIN zuma.catalog_source_items s ON s.product_id=f.product_id
      ORDER BY s.brand,s.commercial_code,f.id`,
    )
  ).rows;
  assert.equal(sources.length, 1077);
  assert.equal(new Set(photos.map((p) => p.sha256)).size, photos.length, "duplicate_photo_hash");
  const rows = [];
  for (const s of sources) {
    const item = inventory.items.find((i) => sourceUuid("source", sourceIdentity(i)) === s.id);
    assert(item && s.product_id === sourceUuid("product", sourceIdentity(item)));
    assert.equal(digest(item), s.request_sha256);
    assert.equal(digest(s.evidence), digest(item));
    assert(s.status === "draft" && s.state === "imported" && s.variants === 0);
    const gallery = photos.filter((p) => p.product_id === s.product_id);
    assert(gallery.length <= 1);
    const photo = gallery[0];
    const key = s.brand + ":" + s.commercial_code;
    const proposal = prepared.get(key);
    if (photo) {
      assert(photo.state === "attached" && photo.position === 0);
      assert.equal(s.primary_image_url, photoUrl(photo.object_key));
      assert.equal(photo.sha256, (proposal ?? item.photo)?.sha256);
      assert.equal(photo.id, sourceUuid("photo", sourceIdentity(item) + ":" + photo.sha256));
      const object = (
        await client.query(
          "SELECT metadata->>'size' AS bytes FROM storage.objects WHERE bucket_id='zuma-product-images' AND name=$1",
          [photo.object_key],
        )
      ).rows;
      assert.equal(object.length, 1);
      assert.equal(object[0].bytes, photo.bytes);
    } else {
      assert(!proposal && !item.photo && s.primary_image_url === null);
    }
    const issue = issues.find((i) => i.brand === s.brand && i.code === s.commercial_code);
    const blockers = [
      "Aprobar costo privado y precio de venta Zuma",
      "Definir variante comercial y disponibilidad; no inferir existencias",
    ];
    if (!s.brand_active || !s.category_active) {
      blockers.push("Revisar y activar marca/categoría antes de publicar");
    }
    if (!photo) {
      blockers.push("Fotografía principal pendiente de asociación verificada");
    }
    if (issue) {
      blockers.push(issue.note);
    }
    if (["set", "kit"].includes(item.specifications.kind)) {
      blockers.push(
        "Aprobar venta del set como SKU propio; sin descuento automático de componentes",
      );
    }
    rows.push({
      brand: s.brand,
      code: s.commercial_code,
      name: item.name,
      productId: s.product_id,
      pages: item.sources.map((p) => p.page),
      photo: photo
        ? {
            sha256: photo.sha256,
            url: s.primary_image_url,
            width: photo.width,
            height: photo.height,
            bytes: Number(photo.bytes),
            batch: proposal?.batch ?? "initial",
            file: proposal
              ? `photo-batches/${proposal.batch}/${proposal.file}`
              : `photos/${item.photo.file}`,
          }
        : null,
      photoReview: photo
        ? "associated_verified"
        : rejected.has(key)
          ? "crop_rejected"
          : "individual_association_pending",
      note: rejected.get(key) ?? null,
      assetReview: photo
        ? "Revisar resolución y texto de campaña antes de publicar; asociación documental no equivale a aprobación comercial"
        : null,
      conversionBlockers: blockers,
    });
  }
  await client.query("COMMIT");
  const byBrand = ["esika", "cyzone", "lbel"].map((brand) => {
    const selected = rows.filter((r) => r.brand === brand);
    return {
      brand,
      drafts: selected.length,
      existingPhotos: selected.filter((r) => r.photo?.batch === "initial").length,
      newPhotos: selected.filter((r) => r.photo && r.photo.batch !== "initial").length,
      associated: selected.filter((r) => r.photo).length,
      pending: selected.filter((r) => !r.photo).length,
      rejectedCrops: selected.filter((r) => r.photoReview === "crop_rejected").length,
      identityOrUnitIssues: issues.filter((i) => i.brand === brand).length,
      lowResolution: selected.filter(
        (r) => r.photo && Math.min(r.photo.width, r.photo.height) < 200,
      ).length,
    };
  });
  const summary = {
    code: 0,
    projectRef: PROJECT,
    baseManifestSha256: inventory.manifestSha256,
    byBrand,
    batches: plans,
    draftsOnly: true,
    operationalVariants: 0,
    documentaryEvidenceIntact: true,
    pendingPhotos: photos.filter((p) => p.state !== "attached").length,
    storageObjects: storage.usage.objects,
    storageBytes: storage.usage.bytes,
    conversionReady: false,
    storagePolicySha256: storage.policySha256,
  };
  await writeFile(
    path.join(OUTPUT, "photo-association-summary.json"),
    JSON.stringify(summary, null, 2) + "\n",
  );
  await writeFile(
    path.join(OUTPUT, "photo-association-review.json"),
    JSON.stringify({ summary, rows }, null, 2) + "\n",
  );
  const columns = [
    "brand",
    "code",
    "name",
    "pages",
    "photoReview",
    "photoUrl",
    "note",
    "conversionBlockers",
  ];
  await writeFile(
    path.join(OUTPUT, "photo-association-review.csv"),
    "\ufeff" +
      [
        columns,
        ...rows.map((r) => [
          r.brand,
          r.code,
          r.name,
          r.pages.join(";"),
          r.photoReview,
          r.photo?.url,
          r.note,
          r.conversionBlockers.join(" | "),
        ]),
      ]
        .map((r) => r.map(csv).join(","))
        .join("\r\n") +
      "\r\n",
  );
  await writeFile(
    path.join(OUTPUT, "photo-association-review.html"),
    `<!doctype html><html lang="es"><meta charset="utf-8"><title>Fotografías documentales Zuma</title><style>body{font:16px system-ui;background:#fff9f5;color:#492037;margin:24px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:16px}article{padding:16px;border:1px solid #dab6c8;border-radius:12px;background:white}img{width:100%;height:250px;object-fit:contain}small{display:block}table{border-collapse:collapse}td,th{padding:8px;border:1px solid}</style><h1>Fotografías documentales de campaña 18/2026</h1><p>Solo borradores. Sin aprobación de precios ni disponibilidad. Los pendientes no se asocian automáticamente.</p><table><tr><th>Marca</th><th>Borradores</th><th>Con foto</th><th>Pendientes</th></tr>${byBrand.map((b) => `<tr><td>${b.brand}</td><td>${b.drafts}</td><td>${b.associated}</td><td>${b.pending}</td></tr>`).join("")}</table><main>${rows
      .filter((r) => r.photo)
      .map(
        (r) =>
          `<article><img loading="lazy" src="${escape(r.photo.file)}" alt="${escape(r.name)}"><h2>${escape(r.name)}</h2><b>${r.brand} · ${r.code}</b><small>PDF: ${r.pages.join(", ")} · lote ${r.photo.batch}</small><small>${r.photo.width}×${r.photo.height} · ${r.photo.bytes} bytes</small><p>${escape(r.assetReview)}</p></article>`,
      )
      .join("")}</main></html>`,
  );
  console.log(JSON.stringify(summary));
} catch {
  console.error(JSON.stringify({ code: 2, reason: "photo_audit_incomplete" }));
  process.exitCode = 2;
} finally {
  await client?.end().catch(() => {});
}
