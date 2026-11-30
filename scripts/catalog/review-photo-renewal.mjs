import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ROOT, OUTPUT } from "./prepare-inventory.mjs";
import { connectAdministrative, verifyStorage } from "./development-target.mjs";
import { approvedMigrationSource } from "./approval-contract.mjs";
import { supplementalPhotoPlanSchema } from "../../src/services/catalog/supplement-photos.ts";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import { photoUrl } from "../../src/schemas/product-photos.ts";
import { PROVISIONAL_PLACEHOLDER_KEY } from "../../src/config/provisional-catalog.ts";
import { renderPhotoReviewGallery } from "./photo-review-gallery.mjs";

// Auditoría de lectura. No inicia sesiones ni cambia productos o fotografías.
const csv = (value) =>
  '"' +
  String(/^[=+@\-\t\r]/.test(String(value ?? "")) ? "'" + value : (value ?? "")).replaceAll(
    '"',
    '""',
  ) +
  '"';
let client;
try {
  assert(
    process.argv.length === 2 &&
      !process.env.VERCEL &&
      process.env.ZUMA_ENVIRONMENT !== "production",
  );
  await approvedMigrationSource();
  const directory = path.join(OUTPUT, "photo-renewal"),
    baseline = JSON.parse(await readFile(path.join(directory, "baseline.json"), "utf8")),
    plansDirectory = path.join(ROOT, "data/catalogs/c18-2026/photo-batches"),
    decisions = new Map();
  const sources = JSON.parse(
      await readFile(path.join(ROOT, "data/catalogs/c18-2026/page-review.json"), "utf8"),
    ),
    native = JSON.parse(await readFile(path.join(directory, "pdf-native-audit.json"), "utf8")),
    blockers = JSON.parse(await readFile(path.join(plansDirectory, "review-issues.json"), "utf8")),
    sourceAssessments = JSON.parse(
      await readFile(path.join(plansDirectory, "pdf-usability.json"), "utf8"),
    ),
    pageIndex = sources.map((source) => {
      const page = native
        .find((n) => n.brand === source.brand)
        ?.pagesMetadata.find((p) => p.page === source.page);
      assert(page && page.images === 1 && page.sameNativeSize);
      return {
        brand: source.brand,
        page: source.page,
        originalSha256: source.originalSha256,
        width: page.width,
        height: page.height,
      };
    });
  for (const file of (await readdir(plansDirectory))
    .filter((f) => /^\d{3}\.json$/.test(f))
    .sort()) {
    const plan = supplementalPhotoPlanSchema.parse(
      JSON.parse(await readFile(path.join(plansDirectory, file), "utf8")),
    );
    for (const entry of plan.entries) {
      decisions.set(entry.brand + ":" + entry.code, { ...entry, batch: file.slice(0, 3) });
    }
  }
  client = await connectAdministrative();
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  const storage = await verifyStorage(client);
  const rows = (
    await client.query(`SELECT s.brand,s.commercial_code,s.product_id,s.evidence,s.request_sha256,
    p.status,p.primary_image_url,p.name AS operational_name,b.slug AS brand_slug,c.slug AS category_slug,
    (p.status='published' AND b.is_active AND c.is_active AND EXISTS(SELECT 1 FROM zuma.product_variants v WHERE v.product_id=p.id AND v.is_active)) AS visible,
    (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.position)
     FROM zuma.product_photos f WHERE f.product_id=p.id AND f.state='attached') AS photos
    FROM zuma.catalog_source_items s JOIN zuma.products p ON p.id=s.product_id
    JOIN zuma.brands b ON b.id=p.brand_id JOIN zuma.categories c ON c.id=p.category_id ORDER BY s.brand,s.commercial_code`)
  ).rows;
  assert.equal(rows.length, baseline.sources.length);
  assert.equal(rows.length, 1077);
  const results = rows.map((r) => {
    const before = baseline.sources.find((b) => b.product_id === r.product_id);
    assert(before && before.request_sha256 === r.request_sha256);
    assert.deepEqual(r.evidence, before.evidence);
    assert.equal(r.status, before.status);
    for (const previous of before.photos ?? []) {
      assert.deepEqual(
        r.photos?.find((p) => p.id === previous.id),
        previous,
      );
    }
    if (before.photos?.length) {
      assert.equal(r.primary_image_url, before.primary_image_url);
    }
    const sourceAssessment = sourceAssessments.find(
      (a) => a.brand === r.brand && a.code === r.commercial_code,
    );
    if (sourceAssessment) {
      assert.equal(sourceAssessment.sourceHash, r.request_sha256);
      assert.deepEqual(
        sourceAssessment.examinedPages,
        r.evidence.sources.map((s) => s.page),
      );
    }
    const decision = decisions.get(r.brand + ":" + r.commercial_code),
      main = r.photos?.find((p) => p.position === 0),
      issue = main
        ? null
        : decision?.status === "rejected"
          ? decision.note
          : "Pendiente de revisión visual individual; no aprobado por coincidencia de nombre.",
      lowResolution = !!main && Math.min(main.width, main.height) < 200;
    if (main) {
      assert.equal(r.primary_image_url, photoUrl(main.object_key));
      if (!before.photos?.length) {
        assert(decision?.status === "approved");
      }
    }
    return {
      brand: r.brand,
      code: r.commercial_code,
      name: r.evidence.name,
      productId: r.product_id,
      category: r.evidence.category,
      operationalName: r.operational_name,
      sourceAssessment: sourceAssessment ?? null,
      status: r.status,
      sourceHash: r.request_sha256,
      revision: digest({
        productId: r.product_id,
        sourceHash: r.request_sha256,
        name: r.operational_name,
        brandSlug: r.brand_slug,
        categorySlug: r.category_slug,
        status: r.status,
        primaryUrl: r.primary_image_url,
        photoSha256: main?.sha256 ?? null,
      }),
      visibleGeneric:
        !!r.visible && !main && r.primary_image_url === photoUrl(PROVISIONAL_PLACEHOLDER_KEY),
      photoBlocked:
        r.operational_name !==
          r.evidence.name +
            (r.evidence.specifications.variant ? " — " + r.evidence.specifications.variant : "") ||
        r.brand_slug !== r.brand ||
        r.category_slug !== r.evidence.category ||
        blockers.some((b) => b.brand === r.brand && b.code === r.commercial_code && b.blocksPhoto),
      kind: r.evidence.specifications.kind,
      specifications: r.evidence.specifications,
      pages: r.evidence.sources.map((s) => s.page),
      primaryUrl: main ? r.primary_image_url : null,
      authentic: !!main,
      newPhoto: !!main && !before.photos?.length,
      lowResolution,
      review: main
        ? "verified"
        : decision?.status === "rejected"
          ? "rejected_crop"
          : "not_visually_verified",
      issue,
      candidate:
        decision?.status === "rejected"
          ? `../photo-batches/${decision.batch}/${r.brand}-${r.commercial_code}.png`
          : null,
      currentPhoto: main ? { sha256: main.sha256, width: main.width, height: main.height } : null,
      proposedCrop: decision
        ? {
            page: decision.page,
            identityPage: decision.identityPage,
            crop: decision.crop,
            ...(decision.polygon ? { polygon: decision.polygon } : {}),
            note: decision.note,
            status: decision.status,
          }
        : null,
    };
  });
  for (const item of results.filter((r) => r.newPhoto)) {
    const decision = decisions.get(item.brand + ":" + item.code),
      manifest = JSON.parse(
        await readFile(path.join(OUTPUT, "photo-batches", decision.batch, "manifest.json"), "utf8"),
      ),
      { manifestSha256, ...body } = manifest;
    assert.equal(digest(body), manifestSha256);
    const expected = body.photos.find((p) => p.brand === item.brand && p.code === item.code),
      actual = rows
        .find((r) => r.product_id === item.productId)
        ?.photos?.find((p) => p.position === 0);
    assert(expected && actual && expected.sha256 === actual.sha256);
  }
  await client.query("COMMIT");
  await client.end();
  client = null;
  const byBrand = ["esika", "cyzone", "lbel"].map((brand) => {
    const items = results.filter((r) => r.brand === brand);
    return {
      brand,
      total: items.length,
      authentic: items.filter((r) => r.authentic).length,
      newPhotos: items.filter((r) => r.newPhoto).length,
      missing: items.filter((r) => !r.authentic).length,
      rejectedCrops: items.filter((r) => r.review === "rejected_crop").length,
      notVisuallyVerified: items.filter((r) => r.review === "not_visually_verified").length,
      lowResolution: items.filter((r) => r.lowResolution).length,
      priorityGeneric: items.filter((r) => r.visibleGeneric).length,
      documentedExternalSourceNeeded: items.filter((r) => r.sourceAssessment && !r.authentic)
        .length,
    };
  });
  const summary = {
    code: 0,
    projectRef: "emdbwbiybqbotwdtlula",
    byBrand,
    storage: storage.usage,
    replacementsWithHigherResolution: 0,
    originalPhotosPreserved: true,
    automaticPublication: false,
    baseManifestSha256: "b0e04295f00c586158c55449cad1835ce80f51e0af1c42da49e4a7bea54f1f1a",
    datasetSha256: digest(
      results.map((r) => ({
        productId: r.productId,
        sourceHash: r.sourceHash,
        revision: r.revision,
      })),
    ),
  };
  const report = { ...summary, pageIndex, results };
  await writeFile(path.join(directory, "review.json"), JSON.stringify(report, null, 2) + "\n");
  const fields = [
    "brand",
    "code",
    "name",
    "kind",
    "category",
    "visibleGeneric",
    "pages",
    "authentic",
    "newPhoto",
    "lowResolution",
    "review",
    "issue",
    "sourceAssessment",
    "primaryUrl",
  ];
  await writeFile(
    path.join(directory, "review.csv"),
    [
      fields.map(csv).join(","),
      ...results.map((r) =>
        fields
          .map((f) =>
            csv(
              f === "sourceAssessment"
                ? (r[f]?.reason ?? "")
                : Array.isArray(r[f])
                  ? r[f].join(";")
                  : r[f],
            ),
          )
          .join(","),
      ),
    ].join("\r\n") + "\r\n",
  );
  await writeFile(path.join(directory, "review.html"), renderPhotoReviewGallery(report));
  await writeFile(path.join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary));
} catch {
  console.error(JSON.stringify({ code: 2, reason: "photo_renewal_audit_incomplete" }));
  process.exitCode = 2;
} finally {
  await client?.end().catch(() => {});
}
