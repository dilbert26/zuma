import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pg from "pg";
import { ROOT, OUTPUT, loadInventory } from "./prepare-inventory.mjs";
import {
  configuration,
  connectAdministrative,
  verifyDestination,
  snapshot,
  preserve,
  verifyStorage,
  verifyExtension,
  extensionTables,
  sha,
} from "./development-target.mjs";
import { CatalogImportRepository } from "../../src/repositories/catalog-import.ts";
import { sourceUuid } from "../../src/services/catalog/import-manifest.ts";
import { importSourceItem } from "../../src/services/catalog/import-batch.ts";
import { loadProductStorage } from "../../src/lib/product-storage.ts";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "../../src/config/development-schema.ts";

const migrationFile = path.join(ROOT, "src/db/migrations/0008_catalog_sources.sql");
const args = process.argv.slice(2);
const mode = args[0] ?? "--inspect";
let client,
  pool,
  begun = false,
  commitAttempted = false,
  commitConfirmed = false,
  phase = "local_integrity";
try {
  assert(["--inspect", "--apply-extension", "--import"].includes(mode));
  const migration = await readFile(migrationFile),
    migrationSha256 = sha(migration);
  const inventory = await loadInventory();
  assert(inventory.sources.rightsConfirmedByOwner === true);
  const marker = JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER);
  for (const [file, hash] of Object.entries(marker.migrations)) {
    assert.equal(sha(await readFile(path.join(ROOT, "src/db/migrations", file))), hash);
  }
  if (mode !== "--inspect") {
    assert(
      args.length === 2 &&
        args[1] === (mode === "--apply-extension" ? migrationSha256 : inventory.manifestSha256),
      "approval_digest_invalid",
    );
  }
  phase = "readonly_preflight";
  client = await connectAdministrative();
  await client.query("BEGIN READ ONLY");
  const before = await snapshot(client),
    storageBefore = await verifyStorage(client);
  const existingExtension = extensionTables.every((t) => before[t]);
  assert.equal(Object.keys(before).length, existingExtension ? 35 : 33);
  const admins = (await client.query("SELECT user_id FROM zuma.admin_identity WHERE enabled")).rows;
  assert.equal(admins.length, 1);
  const operator = admins[0].user_id;
  const taxonomy = {
    brands: (await client.query("SELECT slug,name FROM zuma.brands ORDER BY slug")).rows,
    categories: (await client.query("SELECT slug,name FROM zuma.categories ORDER BY slug")).rows,
  };
  await client.query("COMMIT");
  await writeFile(
    path.join(OUTPUT, "preflight.json"),
    JSON.stringify(
      {
        migrationSha256,
        manifestSha256: inventory.manifestSha256,
        tables: Object.fromEntries(Object.entries(before).map(([k, v]) => [k, v.count])),
        storage: storageBefore,
        taxonomy,
      },
      null,
      2,
    ) + "\n",
  );
  if (mode === "--inspect") {
    console.log(
      JSON.stringify({
        code: 0,
        projectRef: marker.projectRef,
        contract: 7,
        tlsBothLegs: "TLSv1.3",
        tables: Object.keys(before).length,
        migrationSha256,
        manifestSha256: inventory.manifestSha256,
        storage: storageBefore,
        taxonomy,
      }),
    );
  } else if (mode === "--apply-extension") {
    assert(!existingExtension, "extension_already_exists");
    phase = "activity";
    assert.equal(
      (
        await client.query(
          "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename IN ('postgres','zuma_app') AND (xact_start IS NOT NULL OR state IS DISTINCT FROM 'idle')",
        )
      ).rows[0].count,
      0,
    );
    await verifyDestination(client, "postgres");
    phase = "migration";
    await client.query("BEGIN");
    begun = true;
    const sql = migration.toString("utf8");
    assert(sql.includes("BEGIN;") && /COMMIT;\s*$/.test(sql));
    await client.query(sql.replace("BEGIN;", "").replace(/COMMIT;\s*$/, ""));
    // Comentario de la extensión; no cambia el contrato operativo ni esquemas ajenos.
    await client.query(
      `COMMENT ON TABLE zuma.catalog_source_items IS 'zuma:catalog-sources:v1:emdbwbiybqbotwdtlula:${migrationSha256}'`,
    );
    phase = "precommit_validation";
    await verifyDestination(client, "postgres");
    await verifyExtension(client, migrationSha256);
    preserve(before, await snapshot(client));
    assert.deepEqual(await verifyStorage(client), storageBefore);
    commitAttempted = true;
    const commit = await client.query("COMMIT");
    assert.equal(commit.command, "COMMIT");
    commitConfirmed = true;
    begun = false;
    await client.end();
    client = await connectAdministrative();
    await client.query("BEGIN READ ONLY");
    await verifyExtension(client, migrationSha256);
    preserve(before, await snapshot(client));
    await client.query("COMMIT");
    console.log(
      JSON.stringify({
        code: 0,
        projectRef: marker.projectRef,
        coreContract: 7,
        documentalExtension: 1,
        migrationSha256,
        commitConfirmed,
        tablesCreated: extensionTables,
        existingDataIntact: true,
      }),
    );
  } else {
    assert(existingExtension, "extension_not_installed");
    await verifyExtension(client, migrationSha256);
    const eligible = inventory.items.filter(
      (i) => i.review.state === "verified" && i.confidence === "high",
    );
    const photoTotal = inventory.photos.reduce((sum, p) => sum + p.bytes, 0);
    assert(
      BigInt(storageBefore.usage.bytes) + BigInt(photoTotal) < 1_000_000_000n,
      "storage_capacity_insufficient",
    );
    await client.end();
    client = null;
    const options = await configuration(false);
    pool = new pg.Pool({ ...options, max: 4 });
    pool.on("error", () => {});
    const store = new CatalogImportRepository(
      pool,
      sourceUuid("batch", inventory.manifestSha256),
      operator,
      (c) => verifyDestination(c, "zuma_app"),
    );
    const storage = await loadProductStorage(ROOT);
    phase = "batch";
    await store.batch(inventory.manifestSha256, inventory.sources.documents);
    const results = [];
    // Cuatro trabajadores como máximo; mismo identificador se serializa en SQL.
    // Ante un fallo dejan de aceptar trabajo y esperan las operaciones ya iniciadas.
    let cursor = 0,
      failure,
      failureItem;
    const worker = async () => {
      while (!failure && cursor < eligible.length) {
        const item = eligible[cursor++];
        try {
          phase = "item";
          let photo = null;
          if (item.photo) {
            const metadata = inventory.photos.find(
              (p) =>
                p.sha256 === item.photo.sha256 && p.brand === item.brand && p.code === item.code,
            );
            assert(metadata);
            const data = await readFile(path.join(OUTPUT, "photos", item.photo.file));
            photo = {
              data,
              sha256: metadata.sha256,
              bytes: metadata.bytes,
              width: metadata.width,
              height: metadata.height,
            };
          }
          const result = await importSourceItem(store, storage, item, photo);
          results.push({ brand: item.brand, code: item.code, ...result });
          if (results.length % 25 === 0) {
            console.log(JSON.stringify({ completed: results.length, total: eligible.length }));
          }
        } catch (error) {
          failure = error;
          failureItem = {
            brand: item.brand,
            code: item.code,
            reason: error.reason ?? error.code ?? "item_failed",
          };
        }
      }
    };
    await Promise.all(Array.from({ length: 4 }, worker));
    await writeFile(
      path.join(OUTPUT, "import-progress.json"),
      JSON.stringify(
        {
          manifestSha256: inventory.manifestSha256,
          completed: results.length,
          failure: failureItem ?? null,
          results,
        },
        null,
        2,
      ) + "\n",
    );
    if (failure) {
      throw failure;
    }
    await pool.end();
    pool = null;
    phase = "independent_verification";
    client = await connectAdministrative();
    await client.query("BEGIN READ ONLY");
    const after = await snapshot(client);
    preserve(before, after, true);
    await verifyExtension(client, migrationSha256);
    const storageAfter = await verifyStorage(client);
    assert.deepEqual(storageAfter.bucket, storageBefore.bucket);
    assert.equal(storageAfter.policySha256, storageBefore.policySha256);
    const summary = (
      await client.query(
        "SELECT s.brand,count(*)::int AS drafts,count(*) FILTER(WHERE s.photo_id IS NOT NULL)::int AS photos,count(*) FILTER(WHERE p.status<>'draft' OR s.state<>'imported' OR s.variant_id IS NOT NULL)::int AS inconsistent FROM zuma.catalog_source_items s JOIN zuma.products p ON p.id=s.product_id WHERE s.batch_id=$1 GROUP BY s.brand ORDER BY s.brand",
        [sourceUuid("batch", inventory.manifestSha256)],
      )
    ).rows;
    assert.equal(
      summary.reduce((s, r) => s + r.drafts, 0),
      eligible.length,
    );
    assert(summary.every((r) => r.inconsistent === 0));
    await client.query("COMMIT");
    const report = {
      code: 0,
      manifestSha256: inventory.manifestSha256,
      migrationSha256,
      summary,
      created: results.filter((r) => r.created).length,
      reused: results.filter((r) => !r.created).length,
      existingDataIntact: true,
      storageObjectsAdded: storageAfter.usage.objects - storageBefore.usage.objects,
      results,
    };
    const reportFile = path.join(
      OUTPUT,
      report.created ? "import-first.json" : "import-repeat.json",
    );
    await writeFile(reportFile, JSON.stringify(report, null, 2) + "\n");
    console.log(JSON.stringify({ ...report, results: undefined }));
  }
} catch (error) {
  let rollbackConfirmed = false;
  if (begun && !commitAttempted) {
    try {
      await client.query("ROLLBACK");
      rollbackConfirmed = true;
    } catch {
      /* Conservar incertidumbre y detenerse. */
    }
  }
  console.error(
    JSON.stringify({
      code: 2,
      phase,
      reason: error.reason ?? error.code ?? "validation_failed",
      commitAttempted,
      commitConfirmed,
      rollbackConfirmed,
    }),
  );
  process.exitCode = 2;
} finally {
  if (pool) {
    await pool.end().catch(() => {});
  }
  if (client) {
    await client.end().catch(() => {});
  }
}
