import assert from "node:assert/strict";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { configuration, verifyDestination } from "./development-target.mjs";
import { ROOT } from "./prepare-inventory.mjs";
import { readCatalogReviewRecords } from "../../src/repositories/catalog-approval.ts";
import { reviewRecord } from "../../src/services/catalog/commercial-review.ts";
import { approvalSheetRows, encodeApprovalCsv } from "../../src/services/catalog/approval-sheet.ts";

// Solo diagnóstico y vista local: sin sesión simulada, aprobación ni escritura remota.
const tables = [
  "products",
  "product_variants",
  "product_photos",
  "brands",
  "categories",
  "catalog_source_items",
  "catalog_import_batches",
];
async function fingerprint(client) {
  const result = {};
  for (const table of tables) {
    // Identificadores de una lista constante del código, nunca entradas externas.
    result[table] = (
      await client.query(
        `SELECT count(*)::int AS count,encode(sha256(convert_to(coalesce(string_agg(encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex'),'' ORDER BY id),''),'UTF8')),'hex') AS sha256 FROM zuma.${table} t`,
      )
    ).rows[0];
  }
  return result;
}
const escape = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
let client;
try {
  assert(
    !process.env.VERCEL &&
      process.env.ZUMA_ENVIRONMENT !== "production" &&
      process.argv.length === 2,
  );
  client = new pg.Client({
    ...(await configuration(false)),
    application_name: "zuma_catalog_review_readonly",
  });
  client.on("error", () => {});
  await client.connect();
  await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  await verifyDestination(client, "zuma_app");
  const before = await fingerprint(client);
  const extension = (
    await client.query(
      "SELECT obj_description(to_regclass('zuma.catalog_commercial_approvals'),'pg_class') AS marker",
    )
  ).rows[0].marker;
  assert(extension === null || extension === "zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula");
  const rows = (await readCatalogReviewRecords(client, Boolean(extension))).map(reviewRecord);
  assert.equal(rows.length, 1077);
  const byBrand = ["esika", "cyzone", "lbel"].map((brand) => {
    const items = rows.filter((r) => r.brand === brand);
    return {
      brand,
      drafts: items.length,
      photographed: items.filter((r) => r.photo).length,
      approved: items.filter((r) => r.approved).length,
      issues: items.filter((r) => r.issues.length).length,
    };
  });
  const after = await fingerprint(client);
  assert.deepEqual(after, before);
  await client.query("COMMIT");
  await client.end();
  client = null;
  const directory = path.join(ROOT, "output/catalog-import/c18-2026/commercial-review");
  await mkdir(directory, { recursive: true });
  const featured = rows.filter((r) => r.photo && !r.approved);
  await writeFile(
    path.join(directory, "primera-seleccion.csv"),
    encodeApprovalCsv(approvalSheetRows(featured)),
    "utf8",
  );
  await writeFile(
    path.join(directory, "revision.json"),
    JSON.stringify({ byBrand, approvalEnabled: Boolean(extension), rows }, null, 2) + "\n",
  );
  const cards = rows
    .map(
      (r) =>
        `<article data-brand="${r.brand}" data-category="${escape(r.category)}" data-photo="${r.photo ? "yes" : "no"}" data-issues="${r.issues.length ? "yes" : "no"}" data-search="${escape((r.code + " " + r.name).toLowerCase())}">${r.photo ? `<img loading="lazy" src="${escape(r.photo.url)}" alt="${escape(r.name)}">` : "<div class=missing>Fotografía pendiente</div>"}<h2>${escape(r.name)}</h2><p><b>${escape(r.brand.toUpperCase())} · ${escape(r.code)}</b> · ${escape(r.category)}</p><p>Páginas ${r.pages.join(", ")}</p>${r.issues.map((i) => `<p class=error>${escape(i)}</p>`).join("")}${r.warnings.map((w) => `<p class=warning>${escape(w)}</p>`).join("")}<details><summary>Atributos y referencias históricas</summary><pre>${escape(JSON.stringify(r.specifications, null, 2))}</pre><ul>${r.historicalPrices.map((p) => `<li>Página ${p.page}: campaña ${p.campaignCents ?? "no indicado"} centavos; ${escape(p.kind)}. ${escape(p.conditions ?? "")}</li>`).join("")}</ul></details><p>SKU propuesto: ${escape(r.proposedSku)}</p><p>Venta, costo y existencias: <b>pendientes de tu aprobación</b></p><label><input class=pick type=checkbox ${r.issues.length ? "disabled" : ""}> Incluir en mi selección local</label></article>`,
    )
    .join("");
  const categories = [...new Set(rows.map((r) => r.category))].sort();
  const html = `<!doctype html><html lang=es><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><meta name=robots content=noindex><meta http-equiv=Content-Security-Policy content="default-src 'none'; img-src https://emdbwbiybqbotwdtlula.supabase.co; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>Zuma · Revisión comercial</title><style>body{font-family:system-ui;margin:0;background:#fffaf5;color:#4b2634}header{padding:28px;background:#f3e2df}h1{font-family:Georgia;font-size:38px}main{padding:24px}nav{display:flex;gap:14px;flex-wrap:wrap;margin:20px 0}input,select,button{padding:10px;border:1px solid #ceb4bd;border-radius:8px;background:white;color:inherit}#grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(320px,100%),1fr));gap:18px}article{padding:20px;border:1px solid #e6cfd5;border-radius:14px;background:white}article[hidden]{display:none}article img{width:100%;height:220px;object-fit:contain}h2{font-size:19px}pre{white-space:pre-wrap;word-break:break-word;font-size:12px}details{margin:18px 0}.error{color:#a12d42}.warning{color:#805a38;font-size:14px}.missing{height:220px;display:grid;place-items:center;background:#faf4ef}button{cursor:pointer;background:#71354b;color:white}</style><header><b>zuma · REVISIÓN LOCAL</b><h1>Tu primera selección comercial.</h1><p>1.077 fichas · ${featured.length} con fotografía · Ningún precio, costo ni stock aprobado automáticamente.</p><p>Esta vista es de solo lectura: las selecciones permanecen en esta página y no modifican Supabase. La aprobación efectiva estará en /admin/importados después de activar 0009.</p></header><main><nav><label>Marca <select id=brand><option value="">Todas</option><option value=esika>Ésika</option><option value=cyzone>Cyzone</option><option value=lbel>L’Bel</option></select></label><label>Categoría <select id=category><option value="">Todas</option>${categories.map((c) => `<option>${escape(c)}</option>`).join("")}</select></label><label>Nombre o código <input id=q></label><label>Fotografía <select id=photo><option value=yes>Con fotografía</option><option value="">Todas</option><option value=no>Sin fotografía</option></select></label><label>Incidencias <select id=issues><option value="">Todas</option><option value=yes>Con incidencias</option></select></label><button id=pick>Seleccionar visibles sin incidencias</button><button id=reset>Vaciar selección</button></nav><p id=count></p><p id=selected></p><p>Completa la plantilla <b>primera-seleccion.csv</b> en Excel, importando las columnas como texto. Los campos comerciales están vacíos; no se guardará nada desde este archivo HTML.</p><div id=grid>${cards}</div></main><script>const ids=['brand','category','photo','issues','q'],cards=[...document.querySelectorAll('article')];function filter(){let n=0;for(const card of cards){card.hidden=ids.some(id=>{const v=document.getElementById(id).value.toLowerCase();return v&&(id==='q'?!card.dataset.search.includes(v):card.dataset[id].toLowerCase()!==v)});if(!card.hidden)n++}document.getElementById('count').textContent=n+' artículos visibles'}function count(){document.getElementById('selected').textContent=document.querySelectorAll('.pick:checked').length+' seleccionados para revisión local'}for(const id of ids)document.getElementById(id).addEventListener('input',filter);for(const pick of document.querySelectorAll('.pick'))pick.addEventListener('change',count);document.getElementById('pick').onclick=()=>{for(const c of cards)if(!c.hidden&&!c.querySelector('.pick').disabled)c.querySelector('.pick').checked=true;count()};document.getElementById('reset').onclick=()=>{for(const c of cards)c.querySelector('.pick').checked=false;count()};filter();count();</script></html>`;
  await writeFile(path.join(directory, "vista-previa.html"), html, "utf8");
  const result = {
    code: 0,
    projectRef: "emdbwbiybqbotwdtlula",
    readOnly: true,
    integrityVerified: true,
    approvalEnabled: Boolean(extension),
    byBrand,
    photographed: featured.length,
    output: "output/catalog-import/c18-2026/commercial-review",
  };
  await writeFile(path.join(directory, "resultado.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result));
} catch {
  console.log(JSON.stringify({ code: 2, reason: "commercial_review_not_confirmed" }));
  process.exitCode = 2;
} finally {
  await client?.end().catch(() => {});
}
