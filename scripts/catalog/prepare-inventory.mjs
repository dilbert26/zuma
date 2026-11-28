import { readFile, writeFile, mkdir, lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { normalizePhoto } from "../../src/services/administration/photo-content.ts";
import { digest, prepareSourceItems } from "../../src/services/catalog/import-manifest.ts";
import { catalogSourceItemSchema } from "../../src/schemas/catalog-import.ts";

export const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const DATA = path.join(ROOT, "data/catalogs/c18-2026");
export const OUTPUT = path.join(ROOT, "output/catalog-import/c18-2026");
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const json = async (file) => {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1_048_576) {
    throw new Error("manifest_file_invalid");
  }
  return JSON.parse(await readFile(file, "utf8"));
};
const save = async (file, value) => writeFile(file, JSON.stringify(value, null, 2) + "\n");
const escape = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (s) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[s],
  );
// CSV: impedir fórmulas. Para conservar ceros, importar códigos como texto.
const csv = (v) =>
  '"' +
  String(/^[=+@\-\t\r]/.test(String(v ?? "")) ? "'" + v : (v ?? "")).replaceAll('"', '""') +
  '"';

export async function loadInventory() {
  const sources = await json(path.join(DATA, "sources.json")),
    pages = await json(path.join(DATA, "page-review.json"));
  const photos = await json(path.join(DATA, "photos.json"));
  const results = [];
  for (const brand of ["esika", "cyzone", "lbel"]) {
    const result = prepareSourceItems(await json(path.join(DATA, brand + "-observations.json")));
    for (const photo of photos.filter((p) => p.brand === brand)) {
      const items = result.items.filter((i) => i.code === photo.code);
      if (items.length !== 1) {
        throw new Error("photo_identity_ambiguous");
      }
      items[0].photo = {
        sourcePage: photo.sourcePage,
        originalSha256: photo.originalSha256,
        crop: photo.crop,
        sha256: photo.sha256,
        file: photo.file,
        associationVerified: photo.associationVerified,
      };
      catalogSourceItemSchema.parse(items[0]);
    }
    for (const item of result.items) {
      for (const source of item.sources) {
        if (
          !sources.documents.some(
            (d) =>
              d.brand === brand && d.file === source.document && d.sha256 === source.documentSha256,
          ) ||
          !pages.some(
            (p) =>
              p.brand === brand &&
              p.page === source.page &&
              p.originalSha256 === source.originalSha256 &&
              p.visualReview === true,
          )
        ) {
          throw new Error("source_identity_invalid");
        }
      }
    }
    results.push({ brand, ...result });
  }
  const items = results.flatMap((r) => r.items);
  return {
    sources,
    pages,
    photos,
    results,
    items,
    manifestSha256: digest({ sources, pages, items }),
  };
}

async function preparePhotos() {
  const pages = await json(path.join(DATA, "page-review.json")),
    plan = await json(path.join(DATA, "photo-review.json")),
    photos = [];
  for (const entry of plan.filter((p) => p.approved === true && !p.rejection)) {
    const source = pages.find((p) => p.brand === entry.brand && p.page === entry.page);
    const file = path.join(
      ROOT,
      `tmp/pdfs/c18-2026-originals/${entry.brand}/page-${String(entry.page).padStart(3, "0")}.jpeg`,
    );
    const info = await lstat(file);
    if (!info.isFile() || info.isSymbolicLink() || info.size > 10_000_000) {
      throw new Error("original_invalid");
    }
    const bytes = await readFile(file);
    if (!source || hash(bytes) !== source.originalSha256) {
      throw new Error("original_changed");
    }
    const [left, top, width, height] = entry.crop;
    const input = await sharp(bytes).extract({ left, top, width, height }).png().toBuffer();
    const normalized = await normalizePhoto(input, "image/png");
    const relative = entry.brand + "/" + normalized.sha256 + ".webp";
    await mkdir(path.join(OUTPUT, "photos", entry.brand), { recursive: true });
    const output = path.join(OUTPUT, "photos", relative);
    try {
      await writeFile(output, normalized.data, { flag: "wx" });
    } catch (error) {
      if (error.code !== "EEXIST" || hash(await readFile(output)) !== normalized.sha256) {
        throw new Error("photo_changed");
      }
    }
    photos.push({
      brand: entry.brand,
      code: entry.code,
      sourcePage: entry.page,
      originalSha256: source.originalSha256,
      crop: entry.crop,
      sha256: normalized.sha256,
      file: relative,
      associationVerified: true,
      bytes: normalized.bytes,
      width: normalized.width,
      height: normalized.height,
    });
  }
  await save(path.join(DATA, "photos.json"), photos);
}

export async function exportReview(inventory) {
  await mkdir(OUTPUT, { recursive: true });
  const { items, results, pages, manifestSha256 } = inventory;
  await save(path.join(OUTPUT, "inventory.json"), { manifestSha256, items });
  const summary = results.map((result) => ({
    brand: result.brand,
    pagesReviewed: pages.filter((p) => p.brand === result.brand).length,
    uniqueSourceItems: result.items.length,
    variantCodes: result.items.filter((i) => i.specifications.kind === "variant").length,
    sets: result.items.filter((i) => ["set", "kit"].includes(i.specifications.kind)).length,
    duplicatesConsolidated: result.duplicates,
    eligibleDrafts: result.eligible.length,
    requiresCommercialReview: result.items.filter((i) => i.review.state !== "verified").length,
    priceWithoutIndividualAmount: result.items.filter(
      (i) => !i.prices.some((p) => p.campaignCents && ["individual", "set"].includes(p.kind)),
    ).length,
    verifiedPhotos: result.items.filter((i) => i.photo).length,
    photosNotPrepared: result.items.filter((i) => !i.photo).length,
    importedDrafts: null,
    operationalVariantsCreated: 0,
    salePricesApproved: 0,
    stockAssigned: false,
  }));
  await save(path.join(OUTPUT, "summary.json"), { manifestSha256, summary });
  const rows = [
    [
      "marca",
      "codigo",
      "nombre",
      "variante",
      "unidad_venta",
      "contenido",
      "piezas",
      "dimensiones",
      "paginas_pdf",
      "estado_revision",
      "motivo",
      "fotografia_verificada",
      "precio_zuma",
      "costo_zuma",
      "existencias",
    ],
  ];
  for (const i of items) {
    rows.push([
      i.brand,
      i.code,
      i.name,
      i.specifications.variant,
      i.specifications.saleUnit,
      i.specifications.netContent
        ? i.specifications.netContent.value + " " + i.specifications.netContent.unit
        : "",
      i.specifications.pieces,
      i.specifications.dimensions?.asPrinted,
      i.sources.map((s) => s.page).join(" | "),
      i.review.state,
      i.review.notes,
      i.photo ? "sí" : "pendiente",
      "pendiente",
      "pendiente",
      "no asignadas",
    ]);
  }
  await writeFile(
    path.join(OUTPUT, "product-review.csv"),
    "\ufeff" + rows.map((row) => row.map(csv).join(",")).join("\r\n") + "\r\n",
  );
  await writeFile(
    path.join(OUTPUT, "page-review.csv"),
    "\ufeff" +
      [
        ["marca", "pagina_pdf", "revision_visual", "observaciones"],
        ...pages.map((p) => [p.brand, p.page, "realizada", p.notes]),
      ]
        .map((row) => row.map(csv).join(","))
        .join("\r\n"),
  );
  const cards = items
    .filter((i) => i.photo)
    .map(
      (i) =>
        `<article><img loading="lazy" src="photos/${escape(i.photo.file)}" alt="${escape(i.name)}"><h2>${escape(i.name)}</h2><p>${escape(i.brand)} · código ${escape(i.code)} · PDF ${i.photo.sourcePage}</p><p>${escape(i.specifications.variant)} ${escape(i.specifications.netContent?.value)} ${escape(i.specifications.netContent?.unit)}</p><p>Borrador. Precio de Zuma y existencias pendientes.</p></article>`,
    )
    .join("");
  await writeFile(
    path.join(OUTPUT, "review.html"),
    `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Revisión C18/2026</title><style>body{font:16px system-ui;background:#fff9f5;color:#352631;margin:2rem}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:20px}article{background:white;padding:20px;border:1px solid #edd9e2}img{width:100%;height:320px;object-fit:contain}h2{font-size:20px}</style><h1>Revisión documental C18/2026 · Bolivia</h1><p>Fotografías extraídas sin reconstrucción. Autorización comercial confirmada por el propietario. Ninguna oferta histórica está activa en Zuma.</p><p>Inventario completo: product-review.csv e inventory.json. Revisión de las336páginas:page-review.csv. Los registros pendientes no se importan automáticamente.</p><main>${cards}</main></html>`,
  );
  return summary;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv.slice(2).join(" ") !== "--prepare") {
      throw new Error("arguments_invalid");
    }
    await preparePhotos();
    const inventory = await loadInventory();
    console.log(
      JSON.stringify({
        manifestSha256: inventory.manifestSha256,
        summary: await exportReview(inventory),
      }),
    );
  } catch {
    console.error(JSON.stringify({ code: 2, reason: "inventory_preparation_failed" }));
    process.exitCode = 2;
  }
}
