import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readFile, writeFile, lstat } from "node:fs/promises";
import { ROOT, OUTPUT, loadInventory } from "./prepare-inventory.mjs";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import { reviewedPhotoPlan, PhotoReviewError } from "../../src/services/catalog/photo-review.ts";

const execute = promisify(execFile);
const directory = path.join(OUTPUT, "photo-renewal");
async function json(file, limit = 4194304) {
  const info = await lstat(file);
  assert(info.isFile() && !info.isSymbolicLink() && info.size <= limit, "review_file_invalid");
  return JSON.parse(await readFile(file, "utf8"));
}
async function saveNewOrSame(file, value) {
  try {
    await writeFile(file, JSON.stringify(value, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  } catch (error) {
    assert(
      error.code === "EEXIST" && digest(await json(file)) === digest(value),
      "review_file_conflict",
    );
  }
}
/** La evidencia automática se vincula a los bytes WebP realmente preparados,
 * no solamente al rectángulo o a una declaración de confianza. */
export function verifyAutomatedPhotoManifest(document, manifest) {
  for (const decision of document.decisions) {
    if (decision.outcome !== "approved" || !decision.validation) {
      continue;
    }
    const matches = manifest.photos.filter((photo) => photo.productId === decision.productId);
    if (matches.length !== 1 || matches[0].sha256 !== decision.validation.normalizedSha256) {
      throw new PhotoReviewError("review_automated_pixels_changed");
    }
  }
}
/** No ejecuta código ni comandos procedentes del JSON. Solo scripts locales fijos. */
async function run(script, args, timeout = 120000) {
  const result = await execute(
    process.execPath,
    ["--conditions=react-server", path.join(ROOT, "scripts/catalog", script), ...args],
    { cwd: ROOT, windowsHide: true, timeout, maxBuffer: 1048576 },
  );
  const lines = result.stdout.trim().split(/\r?\n/),
    value = JSON.parse(lines.at(-1));
  assert.equal(value.code, 0, "review_operation_incomplete");
  return value;
}
export async function prepareReviewedBatch(input, context, batch, dependencies) {
  if (!/^\d{3}$/.test(batch) || Number(batch) < 16) {
    throw new PhotoReviewError("review_batch_invalid");
  }
  const validated = reviewedPhotoPlan(input, context);
  // Persistir también rechazos y solicitudes de fuente externa, aunque no haya aprobadas.
  await dependencies.saveReview(validated.reviewSha256, validated.document);
  if (!validated.plan) {
    return { code: 0, reviewSha256: validated.reviewSha256, approved: 0, batchCreated: false };
  }
  await dependencies.savePlan(batch, validated.plan);
  const prepared = await dependencies.prepare(batch);
  assert(
    prepared.code === 0 &&
      prepared.approved === validated.approved &&
      /^[a-f0-9]{64}$/.test(prepared.manifestSha256),
  );
  const proofContext = {
    baseManifestSha256: context.baseManifestSha256,
    datasetSha256: context.datasetSha256,
    results: context.results
      .filter((r) => validated.document.decisions.some((d) => d.productId === r.productId))
      .map((r) => ({
        productId: r.productId,
        brand: r.brand,
        code: r.code,
        sourceHash: r.sourceHash,
        revision: r.revision,
        authentic: r.authentic,
        pages: r.pages,
        photoBlocked: r.photoBlocked,
      })),
    pageIndex: context.pageIndex.filter((p) =>
      validated.document.decisions.some((d) => d.brand === p.brand && d.page === p.page),
    ),
  };
  const receipt = {
    code: 0,
    batch,
    reviewSha256: validated.reviewSha256,
    planSha256: digest(validated.plan),
    manifestSha256: prepared.manifestSha256,
    approved: validated.approved,
    context: proofContext,
  };
  await dependencies.saveReceipt(batch, receipt);
  return receipt;
}
export async function applyReviewedBatch(receipt, document, plan, dependencies) {
  if (
    receipt.code !== 0 ||
    !/^\d{3}$/.test(receipt.batch) ||
    Number(receipt.batch) < 16 ||
    !/^[a-f0-9]{64}$/.test(receipt.manifestSha256) ||
    digest(document) !== receipt.reviewSha256 ||
    digest(plan) !== receipt.planSha256
  ) {
    throw new PhotoReviewError("review_receipt_invalid");
  }
  const revalidated = reviewedPhotoPlan(document, receipt.context);
  if (
    revalidated.reviewSha256 !== receipt.reviewSha256 ||
    digest(revalidated.plan) !== receipt.planSha256
  ) {
    throw new PhotoReviewError("review_plan_changed");
  }
  const approved = document.decisions.filter((d) => d.outcome === "approved");
  if (
    approved.length !== receipt.approved ||
    plan.entries.length !== approved.length ||
    plan.entries.some(
      (entry) =>
        !approved.some(
          (d) =>
            d.brand === entry.brand &&
            d.code === entry.code &&
            d.page === entry.page &&
            d.identityPage === entry.identityPage &&
            digest(d.crop) === digest(entry.crop) &&
            digest(d.polygon ?? null) === digest(entry.polygon ?? null) &&
            entry.status === "approved" &&
            entry.note === d.note + " · Revisión " + receipt.reviewSha256,
        ),
    )
  ) {
    throw new PhotoReviewError("review_plan_changed");
  }
  const prepared = await dependencies.prepare(receipt.batch);
  assert(
    prepared.code === 0 && prepared.manifestSha256 === receipt.manifestSha256,
    "review_manifest_changed",
  );
  // El importador comprueba de nuevo TLS, destino, propiedad, ausencia de imágenes ajenas
  // y huellas. La repetición solo reutiliza sus propias asociaciones deterministas.
  const result = await dependencies.apply(receipt.batch, receipt.manifestSha256);
  if (
    result.code !== 0 ||
    result.manifestSha256 !== receipt.manifestSha256 ||
    result.batchNumber !== receipt.batch ||
    !Number.isSafeInteger(result.created) ||
    !Number.isSafeInteger(result.reused) ||
    result.created < 0 ||
    result.reused < 0 ||
    result.created + result.reused !== receipt.approved ||
    result.documentalEvidenceIntact !== true ||
    result.pricesVariantsStockIntact !== true ||
    result.otherProductsIntact !== true
  ) {
    throw new PhotoReviewError("review_result_incomplete");
  }
  return result;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let phase = "arguments",
    associationConfirmed = false;
  try {
    assert(
      !process.env.VERCEL &&
        process.env.ZUMA_ENVIRONMENT !== "production" &&
        process.env.NODE_ENV !== "production",
    );
    const [mode, value, batch] = process.argv.slice(2);
    assert(process.argv.length === 5 && /^\d{3}$/.test(batch) && Number(batch) >= 16);
    const planFile = path.join(ROOT, `data/catalogs/c18-2026/photo-batches/${batch}.json`),
      receiptFile = path.join(directory, `prepared-review-${batch}.json`);
    if (mode === "--prepare") {
      assert(/^review-decisions(?:-[a-f0-9]{12})?\.json$/.test(value), "review_filename_invalid");
      const document = await json(path.join(directory, value));
      phase = "readonly_refresh";
      await run("review-photo-renewal.mjs", []);
      const context = await json(path.join(directory, "review.json"), 8388608);
      const inventory = await loadInventory();
      assert.equal(context.baseManifestSha256, inventory.manifestSha256);
      assert(inventory.sources.rightsConfirmedByOwner === true);
      phase = "prepare";
      const result = await prepareReviewedBatch(document, context, batch, {
        saveReview: (hash, value) =>
          saveNewOrSame(path.join(directory, `evidence-${hash}.json`), value),
        savePlan: (_batch, value) => saveNewOrSame(planFile, value),
        prepare: async (batch) => {
          const result = await run("supplement-photos.mjs", ["--prepare", batch]);
          verifyAutomatedPhotoManifest(
            document,
            await json(path.join(OUTPUT, "photo-batches", batch, "manifest.json")),
          );
          return result;
        },
        saveReceipt: (_batch, value) => saveNewOrSame(receiptFile, value),
      });
      console.log(JSON.stringify(result));
    } else {
      assert(mode === "--apply" && /^[a-f0-9]{64}$/.test(value));
      const receipt = await json(receiptFile);
      assert(receipt.batch === batch && receipt.reviewSha256 === value);
      const document = await json(path.join(directory, `evidence-${value}.json`)),
        plan = await json(planFile);
      phase = "associate";
      const result = await applyReviewedBatch(receipt, document, plan, {
        prepare: async (batch) => {
          const result = await run("supplement-photos.mjs", ["--prepare", batch]);
          verifyAutomatedPhotoManifest(
            document,
            await json(path.join(OUTPUT, "photo-batches", batch, "manifest.json")),
          );
          return result;
        },
        apply: (batch, hash) =>
          run("supplement-photos.mjs", ["--apply", batch, hash, "--provisional-missing"], 600000),
      });
      associationConfirmed = true;
      phase = "readonly_refresh_after_association";
      await run("review-photo-renewal.mjs", []);
      console.log(JSON.stringify(result));
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        code: 2,
        phase,
        associationConfirmed,
        reason: error instanceof PhotoReviewError ? error.reason : "review_operation_blocked",
      }),
    );
    process.exitCode = 2;
  }
}
