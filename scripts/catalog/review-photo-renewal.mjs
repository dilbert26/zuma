import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { ROOT, OUTPUT } from "./prepare-inventory.mjs";
import { connectAdministrative, verifyStorage } from "./development-target.mjs";
import { approvedMigrationSource } from "./approval-contract.mjs";
import { supplementalPhotoPlanSchema } from "../../src/services/catalog/supplement-photos.ts";
import { digest } from "../../src/services/catalog/import-manifest.ts";
import { photoUrl } from "../../src/schemas/product-photos.ts";

// Auditoría de lectura. No inicia sesiones ni cambia productos o fotografías.
const escape = (value) =>
  String(value ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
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
    p.status,p.primary_image_url,
    (SELECT jsonb_agg(to_jsonb(f) ORDER BY f.position)
     FROM zuma.product_photos f WHERE f.product_id=p.id AND f.state='attached') AS photos
    FROM zuma.catalog_source_items s JOIN zuma.products p ON p.id=s.product_id ORDER BY s.brand,s.commercial_code`)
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
  };
  await writeFile(
    path.join(directory, "review.json"),
    JSON.stringify({ ...summary, results }, null, 2) + "\n",
  );
  const fields = [
    "brand",
    "code",
    "name",
    "kind",
    "pages",
    "authentic",
    "newPhoto",
    "lowResolution",
    "review",
    "issue",
    "primaryUrl",
  ];
  await writeFile(
    path.join(directory, "review.csv"),
    [
      fields.map(csv).join(","),
      ...results.map((r) =>
        fields.map((f) => csv(Array.isArray(r[f]) ? r[f].join(";") : r[f])).join(","),
      ),
    ].join("\r\n") + "\r\n",
  );
  const cards = results
    .map((r) => {
      const original = `../../../../tmp/pdfs/c18-2026-originals/${r.brand}/page-${String(r.pages[0]).padStart(3, "0")}.jpeg`,
        image = r.primaryUrl ?? r.candidate ?? original;
      return `<article data-brand="${r.brand}" data-state="${r.review}"><h2>${escape(r.brand)} · ${escape(r.code)} · ${escape(r.name)}</h2><p>${escape(r.review)}${r.lowResolution ? " · resolución limitada" : ""}</p><a href="${escape(image)}"><img loading="lazy" src="${escape(image)}" alt="${escape(r.name)}"></a><p>${escape(r.issue)}</p><p>${escape(JSON.stringify(r.specifications))}</p><p>Origen: ${r.pages.map((p) => `<a href="../../../../tmp/pdfs/c18-2026-originals/${r.brand}/page-${String(p).padStart(3, "0")}.jpeg">p.${p}</a>`).join(" · ")}</p></article>`;
    })
    .join("");
  await writeFile(
    path.join(directory, "review.html"),
    `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta name="viewport" content="width=device-width"><title>Zuma · Revisión fotográfica</title><style>body{font:16px system-ui;background:#fff8f6;color:#542c41;margin:24px}main{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:20px}article{padding:16px;background:white;border:1px solid #ead7dd;overflow-wrap:anywhere}h2{font-size:18px}img{width:100%;height:300px;object-fit:contain}select,input{padding:10px;margin:8px} [hidden]{display:none}</style><h1>Revisión local de fotografías</h1><p>Los registros pendientes no están aprobados. Los recortes rechazados se muestran solamente para revisión; no se suben. No hay controles de publicación en esta galería.</p><label>Buscar <input id="search" type="search"></label><label>Marca <select id="brand"><option value="">Todas</option><option>esika</option><option>cyzone</option><option>lbel</option></select></label><label>Estado <select id="state"><option value="">Todos</option><option value="verified">Verificadas</option><option value="rejected_crop">Recorte rechazado</option><option value="not_visually_verified">Pendientes</option></select></label><main>${cards}</main><script>const fields=['search','brand','state'].map(id=>document.getElementById(id));function filter(){for(const card of document.querySelectorAll('article'))card.hidden=!(card.textContent.toLowerCase().includes(fields[0].value.toLowerCase())&&(!fields[1].value||card.dataset.brand===fields[1].value)&&(!fields[2].value||card.dataset.state===fields[2].value));}fields.forEach(e=>e.addEventListener('input',filter));</script></html>`,
  );
  await writeFile(path.join(directory, "summary.json"), JSON.stringify(summary, null, 2) + "\n");
  console.log(JSON.stringify(summary));
} catch {
  console.error(JSON.stringify({ code: 2, reason: "photo_renewal_audit_incomplete" }));
  process.exitCode = 2;
} finally {
  await client?.end().catch(() => {});
}
