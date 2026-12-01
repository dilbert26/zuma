import assert from "node:assert/strict";
import { readFile, writeFile, mkdir, lstat } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { ROOT, OUTPUT, loadInventory } from "./prepare-inventory.mjs";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import { reviewedPhotoPlan } from "../../src/services/catalog/photo-review.ts";
import { cropCatalogPhoto } from "../../src/services/catalog/photo-crop.ts";
import { normalizePhoto } from "../../src/services/administration/photo-content.ts";
import { verifyAutomatedPhotoManifest } from "./apply-photo-review.mjs";

// No interpreta coincidencias por nombre como aprobaciones. Consume únicamente
// el acta explícita de inspección multimodal automatizada y sus huellas revisadas.
// No abre conexiones ni aplica lotes. La aplicación utiliza el importador privado.
async function json(file) {
  const info = await lstat(file);
  assert(info.isFile() && !info.isSymbolicLink() && info.size < 8388608);
  return JSON.parse(await readFile(file, "utf8"));
}
async function sameOrNew(file, value) {
  try {
    await writeFile(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    assert(error.code === "EEXIST" && digest(await json(file)) === digest(value));
  }
}
try {
  assert(
    process.argv.length === 2 &&
      !process.env.VERCEL &&
      process.env.ZUMA_ENVIRONMENT !== "production" &&
      process.env.NODE_ENV !== "production",
  );
  const inventory = await loadInventory();
  assert(inventory.sources.rightsConfirmedByOwner === true);
  const directory = path.join(OUTPUT, "photo-renewal"),
    context = await json(path.join(directory, "review.json")),
    evidence = await json(
      path.join(ROOT, "data/catalogs/c18-2026/photo-batches/automated-001.json"),
    );
  assert(
    evidence.method === "automated_visual" &&
      evidence.humanReviewed === false &&
      evidence.projectRef === "emdbwbiybqbotwdtlula" &&
      evidence.baseManifestSha256 === inventory.manifestSha256 &&
      context.baseManifestSha256 === inventory.manifestSha256,
  );
  const baseline = await json(path.join(directory, "automated-001/inventory-before.json"));
  assert.equal(baseline.datasetSha256, evidence.datasetSha256);
  const selected = new Map();
  const decisions = [];
  for (const candidate of evidence.candidates) {
    assert(candidate.confidence === "high");
    const record = baseline.results.find(
      (r) => r.brand === candidate.brand && r.code === candidate.code,
    );
    assert(record && !record.authentic && !record.photoBlocked);
    assert(!selected.has(record.productId));
    selected.set(record.productId, candidate);
    const page = baseline.pageIndex.find(
      (p) => p.brand === candidate.brand && p.page === candidate.page,
    );
    assert(page && page.originalSha256 === candidate.originalSha256);
    const original = path.join(
      ROOT,
      `tmp/pdfs/c18-2026-originals/${candidate.brand}/page-${String(candidate.page).padStart(3, "0")}.jpeg`,
    );
    const info = await lstat(original);
    assert(info.isFile() && !info.isSymbolicLink() && info.size < 10000000);
    const bytes = await readFile(original);
    assert.equal(digestBytes(bytes), candidate.originalSha256);
    const normalized = await normalizePhoto(
      await cropCatalogPhoto(bytes, candidate.crop, candidate.polygon),
      "image/png",
    );
    assert.equal(normalized.sha256, candidate.normalizedSha256);
    const decision = {
      productId: record.productId,
      brand: record.brand,
      code: record.code,
      sourceHash: record.sourceHash,
      revision: record.revision,
      outcome: "approved",
      page: candidate.page,
      identityPage: candidate.identityPage ?? candidate.page,
      originalSha256: candidate.originalSha256,
      reviewedAt: evidence.reviewedAt,
      crop: candidate.crop,
      ...(candidate.polygon ? { polygon: candidate.polygon } : {}),
      note:
        "VALIDACIÓN AUTOMATIZADA. " + candidate.identityEvidence + " " + candidate.visualEvidence,
      checks: {
        identity: true,
        presentation: true,
        variant: true,
        completeSet: true,
        crossPage: true,
      },
      examinedPages: record.pages,
      validation: {
        method: "automated_visual",
        agent: "codex",
        confidence: "high",
        identityEvidence: candidate.identityEvidence,
        visualEvidence: candidate.visualEvidence,
        normalizedSha256: normalized.sha256,
      },
    };
    decisions.push(decision);
  }
  const out = path.join(directory, "automated-001");
  await mkdir(out, { recursive: true });
  const batches = [];
  for (let start = 0; start < decisions.length; start += 25) {
    const document = {
      schemaVersion: 1,
      campaign: "2026-18",
      projectRef: evidence.projectRef,
      baseManifestSha256: evidence.baseManifestSha256,
      datasetSha256: evidence.datasetSha256,
      decisions: decisions.slice(start, start + 25),
    };
    const validated = reviewedPhotoPlan(document, context);
    verifyAutomatedPhotoManifest(document, {
      photos: document.decisions.map((d) => ({
        productId: d.productId,
        sha256: d.validation.normalizedSha256,
      })),
    });
    const batch = String(16 + start / 25).padStart(3, "0"),
      file = `review-decisions-${validated.reviewSha256.slice(0, 12)}.json`;
    await sameOrNew(path.join(directory, file), validated.document);
    batches.push({
      batch,
      file,
      approved: validated.approved,
      reviewSha256: validated.reviewSha256,
    });
  }
  const audit = baseline.results
    .filter((r) => !r.authentic)
    .map((r) => {
      const candidate = selected.get(r.productId);
      const reason = candidate
        ? "exact_identity_complete_crop_verified"
        : r.photoBlocked
          ? "documental_identity_conflict"
          : r.sourceAssessment
            ? "documented_source_incomplete"
            : r.kind === "set"
              ? "complete_set_image_not_verified"
              : r.specifications.variant
                ? "variant_and_isolated_complete_image_not_verified"
                : "isolated_complete_image_not_verified";
      return {
        brand: r.brand,
        code: r.code,
        productId: r.productId,
        name: r.name,
        pages: r.pages,
        method: "automated_visual",
        humanReviewed: false,
        confidence: candidate ? "high" : "insufficient",
        outcome: candidate ? "approved" : r.sourceAssessment ? "external_required" : "not_approved",
        reason,
        evidence: candidate ?? r.sourceAssessment ?? null,
      };
    });
  assert.equal(audit.length, 839);
  await sameOrNew(path.join(out, "decisions-all.json"), audit);
  const fields = ["brand", "code", "name", "pages", "outcome", "reason", "method", "confidence"];
  const csv = (s) =>
    '"' +
    String(/^[=+@\-\t\r]/.test(String(s ?? "")) ? "'" + s : (s ?? "")).replaceAll('"', '""') +
    '"';
  await writeFile(
    path.join(out, "decisions-all.csv"),
    "\ufeff" +
      [fields.join(","), ...audit.map((r) => fields.map((f) => csv(r[f])).join(","))].join("\n") +
      "\n",
  );
  await sameOrNew(path.join(out, "batches.json"), batches);
  console.log(
    JSON.stringify({
      code: 0,
      examined: audit.length,
      approved: decisions.length,
      batches,
      notApproved: audit.filter((r) => r.outcome === "not_approved").length,
      externalRequired: audit.filter((r) => r.outcome === "external_required").length,
    }),
  );
} catch {
  console.error(JSON.stringify({ code: 2, reason: "automated_review_blocked" }));
  process.exitCode = 2;
}

function digestBytes(bytes) {
  // La identidad del documento usa JSON canónico; los originales usan bytes SHA-256.
  return createHash("sha256").update(bytes).digest("hex");
}
