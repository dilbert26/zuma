import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import sharp from "sharp";
import pg from "pg";
import {
  configuration,
  connectAdministrative,
  verifyDestination,
  verifyStorage,
  sha,
  PROJECT,
} from "./development-target.mjs";
import {
  approvedMigrationSource,
  catalogState,
  verifyApprovalStructure,
} from "./approval-contract.mjs";
import { ROOT, OUTPUT } from "./prepare-inventory.mjs";
import { readCatalogReviewRecords } from "../../src/repositories/catalog-approval.ts";
import { provisionalPlan } from "../../src/services/catalog/provisional-plan.ts";
import {
  provisionalDecision,
  ProvisionalCatalogRepository,
} from "../../src/repositories/provisional-catalog.ts";
import {
  PROVISIONAL_PURPOSE,
  PROVISIONAL_LABEL,
  PROVISIONAL_PLACEHOLDER_KEY,
} from "../../src/config/provisional-catalog.ts";
import { loadProductStorage } from "../../src/lib/product-storage.ts";
import { photoUrl } from "../../src/schemas/product-photos.ts";
import { digest } from "../../src/services/catalog/import-manifest.ts";

export const DIRECTORY = path.join(OUTPUT, "provisional-run-v1");
const args = process.argv.slice(2),
  mode = args[0] ?? "--plan";
const git = (...a) =>
  execFileSync("git", a, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    windowsHide: true,
  }).trim();
const save = (file, value) =>
  fs.writeFile(path.join(DIRECTORY, file), JSON.stringify(value, null, 2) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
const pinnedFiles = [
  "scripts/catalog/recover-provisional.mjs",
  "scripts/catalog/provisional-development.mjs",
  "src/repositories/provisional-catalog.ts",
  "src/services/catalog/provisional-plan.ts",
  "src/config/provisional-catalog.ts",
  "public/provisional-placeholder.svg",
];
async function json(file) {
  const name = path.join(DIRECTORY, file);
  const s = await fs.lstat(name);
  assert(s.isFile() && !s.isSymbolicLink() && s.size < 32 * 1024 * 1024);
  return JSON.parse(await fs.readFile(name, "utf8"));
}
async function secureDirectory() {
  await fs.mkdir(DIRECTORY, { recursive: false });
  if (process.platform === "win32") {
    execFileSync(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "$ErrorActionPreference='Stop';$p=[Environment]::GetEnvironmentVariable('ZUMA_PROVISIONAL_DIRECTORY');$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;& icacls.exe $p /inheritance:r /grant:r ('*'+$sid+':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' /Q | Out-Null;if($LASTEXITCODE -ne 0){throw 'acl_failed'};foreach($ace in (Get-Acl -LiteralPath $p).Access){if($ace.AccessControlType -eq 'Allow' -and $ace.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18')){throw 'acl_not_private'}}",
      ],
      {
        env: { ...process.env, ZUMA_PROVISIONAL_DIRECTORY: DIRECTORY },
        windowsHide: true,
        stdio: "ignore",
        timeout: 10000,
      },
    );
  } else {
    await fs.chmod(DIRECTORY, 0o700);
  }
}
export async function immutable(c) {
  return (
    await c.query(
      "SELECT 'sources' AS name,count(*)::int AS count,encode(sha256(convert_to(string_agg(to_jsonb(s)::text,'' ORDER BY s.id),'UTF8')),'hex') AS sha256 FROM zuma.catalog_source_items s UNION ALL SELECT 'photos',count(*)::int,encode(sha256(convert_to(string_agg(to_jsonb(ph)::text,'' ORDER BY ph.id),'UTF8')),'hex') FROM zuma.product_photos ph ORDER BY name",
    )
  ).rows;
}
async function existingRuntimeRows(c) {
  const result = {};
  for (const [table, key] of [
    ["product_variants", "id"],
    ["inventory_balances", "variant_id"],
    ["inventory_movements", "id"],
    ["admin_audit_events", "id"],
  ]) {
    result[table] = (
      await c.query(
        `SELECT ${key} AS id,encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS sha256 FROM zuma.${table} t ORDER BY ${key}`,
      )
    ).rows;
  }
  return result;
}
async function noActivity(c) {
  const r = (
    await c.query(
      "SELECT (SELECT count(*)::int FROM pg_stat_activity WHERE pid<>pg_backend_pid() AND datname=current_database() AND usename IN ('postgres','zuma_app') AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL)) AS active,(SELECT count(*)::int FROM zuma.product_creation_operations WHERE transfer_expires_at>clock_timestamp()) AS transfers,(SELECT count(*)::int FROM zuma.product_photos WHERE state IN('pending','deleting')) AS photos",
    )
  ).rows[0];
  assert.deepEqual(r, { active: 0, transfers: 0, photos: 0 }, "operations_active");
}
async function plan() {
  let c;
  try {
    c = await connectAdministrative();
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await verifyDestination(c, "postgres");
    await verifyApprovalStructure(c);
    await noActivity(c);
    const records = await readCatalogReviewRecords(c, true);
    assert.equal(records.length, 1077);
    assert(records.every((r) => r.status === "draft" && !r.approval && r.variants.length === 0));
    assert.equal(new Set(records.map((r) => r.brand + ":" + r.commercial_code)).size, 1077);
    const value = provisionalPlan(records);
    value.rows.filter((r) => r.eligible).forEach(provisionalDecision);
    const backups = {
      projectRef: PROJECT,
      purpose: PROVISIONAL_PURPOSE,
      codeCommit: git("rev-parse", "HEAD"),
      planSha256: value.sha256,
      baseline: await catalogState(c),
      immutable: await immutable(c),
      existingRuntimeRows: await existingRuntimeRows(c),
      storage: await verifyStorage(c),
      products: (
        await c.query(
          "SELECT to_jsonb(p) AS row FROM zuma.products p WHERE id=ANY($1::uuid[]) ORDER BY id",
          [records.map((r) => r.product_id)],
        )
      ).rows.map((r) => r.row),
      brands: (await c.query("SELECT * FROM zuma.brands ORDER BY id")).rows,
      categories: (await c.query("SELECT * FROM zuma.categories ORDER BY id")).rows,
      otherProducts: (
        await c.query(
          "SELECT id,encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex') AS sha256 FROM zuma.products p WHERE NOT(id=ANY($1::uuid[])) ORDER BY id",
          [records.map((r) => r.product_id)],
        )
      ).rows,
      actor: (await c.query("SELECT user_id FROM zuma.admin_identity WHERE singleton AND enabled"))
        .rows,
    };
    assert.equal(backups.actor.length, 1);
    await c.query("ROLLBACK");
    await c.end();
    c = null;
    await secureDirectory();
    await save("plan.json", value);
    await save("backup.json", backups);
    const image = await sharp(path.join(ROOT, "public/provisional-placeholder.svg"))
      .webp({ quality: 85 })
      .toBuffer();
    await fs.writeFile(path.join(DIRECTORY, "placeholder.webp"), image, {
      flag: "wx",
      mode: 0o600,
    });
    const codeFiles = Object.fromEntries(
      await Promise.all(
        pinnedFiles.map(async (file) => [file, sha(await fs.readFile(path.join(ROOT, file)))]),
      ),
    );
    await save("manifest.json", {
      purpose: PROVISIONAL_PURPOSE,
      projectRef: PROJECT,
      planSha256: value.sha256,
      backupSha256: sha(await fs.readFile(path.join(DIRECTORY, "backup.json"))),
      codeCommit: backups.codeCommit,
      codeFiles,
      placeholder: {
        key: PROVISIONAL_PLACEHOLDER_KEY,
        sha256: sha(image),
        bytes: image.length,
        sourceSha256: sha(await fs.readFile(path.join(ROOT, "public/provisional-placeholder.svg"))),
      },
    });
    return {
      code: 0,
      mode: "plan",
      remoteWrites: false,
      backupPrepared: true,
      planSha256: value.sha256,
      byBrand: value.byBrand,
    };
  } finally {
    await c?.query("ROLLBACK").catch(() => {});
    await c?.end().catch(() => {});
  }
}
export async function files() {
  const directory = await fs.lstat(DIRECTORY);
  assert(directory.isDirectory() && !directory.isSymbolicLink());
  assert.equal(
    await fs.realpath(DIRECTORY),
    path.join(await fs.realpath(path.dirname(DIRECTORY)), path.basename(DIRECTORY)),
  );
  const manifest = await json("manifest.json"),
    value = await json("plan.json"),
    backup = await json("backup.json");
  assert.equal(manifest.projectRef, PROJECT);
  assert.equal(manifest.purpose, PROVISIONAL_PURPOSE);
  assert.equal(backup.purpose, PROVISIONAL_PURPOSE);
  assert.equal(manifest.backupSha256, sha(await fs.readFile(path.join(DIRECTORY, "backup.json"))));
  assert.equal(manifest.planSha256, digest(value.rows));
  assert.equal(value.sha256, manifest.planSha256);
  assert.equal(backup.planSha256, manifest.planSha256);
  git("merge-base", "--is-ancestor", manifest.codeCommit, "HEAD");
  for (const file of pinnedFiles) {
    assert.equal(sha(await fs.readFile(path.join(ROOT, file))), manifest.codeFiles[file]);
  }
  assert.equal(git("status", "--porcelain"), "");
  assert.equal(
    sha(await fs.readFile(path.join(ROOT, "public/provisional-placeholder.svg"))),
    manifest.placeholder.sourceSha256,
  );
  return { manifest, value, backup };
}
/** Compara JSONB dentro de PostgreSQL: conserva incluso microsegundos y zona horaria. */
export async function verifyTaxonomies(c, backup, value) {
  for (const [table, key] of [
    ["brands", "brandId"],
    ["categories", "categoryId"],
  ]) {
    const activated = [...new Set(value.rows.filter((r) => r.eligible).map((r) => r[key]))];
    const current = (
      await c.query(
        `WITH originals AS (SELECT * FROM jsonb_to_recordset($1::jsonb) AS b(id uuid,is_active boolean)), restored AS (SELECT to_jsonb(t)||jsonb_build_object('is_active',CASE WHEN t.id=ANY($2::uuid[]) THEN b.is_active ELSE t.is_active END) AS value,t.id=ANY($2::uuid[]) AND NOT t.is_active AS inactive FROM zuma.${table} t LEFT JOIN originals b ON b.id=t.id), hashes AS (SELECT encode(sha256(convert_to(value::text,'UTF8')),'hex') AS hash,inactive FROM restored) SELECT count(*)::int AS count,count(*) FILTER(WHERE inactive)::int AS inactive,encode(sha256(convert_to(coalesce(string_agg(hash,'' ORDER BY hash),''),'UTF8')),'hex') AS sha256 FROM hashes`,
        [
          JSON.stringify(backup[table].map((r) => ({ id: r.id, is_active: r.is_active }))),
          activated,
        ],
      )
    ).rows[0];
    assert.equal(current.inactive, 0, "taxonomy_not_activated");
    assert.deepEqual(
      { name: table, count: current.count, sha256: current.sha256 },
      backup.baseline.data.find((r) => r.name === table),
      "taxonomy_changed",
    );
  }
}
async function verify() {
  const { value, backup } = await files();
  let c;
  try {
    c = await connectAdministrative();
    await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    await verifyDestination(c, "postgres");
    await verifyApprovalStructure(c);
    assert.deepEqual(await immutable(c), backup.immutable, "source_or_photo_changed");
    const currentRuntimeRows = await existingRuntimeRows(c);
    for (const [table, originals] of Object.entries(backup.existingRuntimeRows)) {
      for (const original of originals) {
        assert.deepEqual(
          currentRuntimeRows[table].find((r) => r.id === original.id),
          original,
          "previous_runtime_record_changed",
        );
      }
    }
    await verifyTaxonomies(c, backup, value);
    const state = await catalogState(c);
    const allowed = new Set([
      "products",
      "product_variants",
      "brands",
      "categories",
      "inventory_balances",
      "inventory_movements",
      "admin_audit_events",
    ]);
    assert.equal(state.structureSha256, backup.baseline.structureSha256);
    for (const before of backup.baseline.data) {
      if (!allowed.has(before.name)) {
        assert.deepEqual(
          state.data.find((r) => r.name === before.name),
          before,
          "unrelated_data_changed",
        );
      }
    }
    const rows = (
      await c.query(
        "SELECT s.brand,s.id,p.id AS product_id,p.status,p.primary_image_url,a.decision,a.request_sha256,a.variant_id,v.sku,v.regular_price_cents::text AS price,v.acquisition_cost_cents::text AS cost,i.physical,i.reserved,(SELECT count(*)::int FROM zuma.inventory_movements m WHERE m.operation_id=a.operation_id AND m.variant_id=v.id) AS initial_entries FROM zuma.catalog_source_items s JOIN zuma.products p ON p.id=s.product_id LEFT JOIN zuma.catalog_commercial_approvals a ON a.source_id=s.id LEFT JOIN zuma.product_variants v ON v.id=a.variant_id LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id ORDER BY s.id",
      )
    ).rows;
    assert.equal(rows.length, value.rows.length);
    const products = (
      await c.query("SELECT to_jsonb(p) AS row FROM zuma.products p WHERE id=ANY($1::uuid[])", [
        value.rows.map((r) => r.productId),
      ])
    ).rows.map((r) => r.row);
    for (const original of backup.products) {
      const current = products.find((p) => p.id === original.id),
        planned = value.rows.find((r) => r.productId === original.id);
      assert(current && planned);
      for (const key of Object.keys(original)) {
        if (
          !planned.eligible ||
          !["status", "primary_image_url", "primary_image_alt", "updated_at"].includes(key)
        ) {
          assert.deepEqual(current[key], original[key], "existing_product_attributes_changed");
        }
      }
    }
    const byBrand = [];
    for (const brand of ["esika", "cyzone", "lbel"]) {
      const planned = value.rows.filter((r) => r.brand === brand),
        current = rows.filter((r) => r.brand === brand);
      for (const row of planned) {
        const actual = current.find((r) => r.id === row.sourceId);
        assert(actual);
        if (row.eligible) {
          assert.equal(actual.request_sha256, digest(provisionalDecision(row)));
          assert.equal(actual.variant_id, row.variantId);
          assert.equal(actual.sku, row.sku);
          assert.equal(actual.price, row.price.cents);
          assert.equal(actual.cost, row.price.costCents);
          assert.equal(actual.physical, row.stock);
          assert.equal(actual.reserved, 0);
          assert.equal(actual.initial_entries, 1);
          assert.equal(actual.status, "published");
          assert.equal(
            actual.primary_image_url,
            row.photo?.url ?? photoUrl(PROVISIONAL_PLACEHOLDER_KEY),
          );
        } else {
          assert.equal(actual.variant_id, null);
          assert.equal(actual.status, "draft");
          const original = backup.products.find((p) => p.id === row.productId);
          assert.equal(actual.primary_image_url, original.primary_image_url);
        }
      }
      byBrand.push({
        ...value.byBrand.find((r) => r.brand === brand),
        converted: current.filter((r) => r.variant_id).length,
        visible: current.filter((r) => r.status === "published").length,
      });
    }
    const storage = await verifyStorage(c);
    assert.equal(storage.usage.objects, backup.storage.usage.objects + 1);
    assert.deepEqual(storage.bucket, backup.storage.bucket);
    assert.equal(storage.policySha256, backup.storage.policySha256);
    const ownIds = new Set(value.rows.map((r) => r.productId));
    const unrelated = (
      await c.query(
        "SELECT id,encode(sha256(convert_to(to_jsonb(p)::text,'UTF8')),'hex') AS sha256 FROM zuma.products p WHERE NOT(id=ANY($1::uuid[])) ORDER BY id",
        [[...ownIds]],
      )
    ).rows;
    assert.deepEqual(unrelated, backup.otherProducts);
    // La huella de productos anteriores ajenos se guarda sin datos personales en el informe final.
    await c.query("ROLLBACK");
    const result = {
      code: 0,
      mode: "verify",
      projectRef: PROJECT,
      provisional: true,
      sourceAndOriginalPhotosIntact: true,
      unrelatedTablesIntact: true,
      unrelatedProducts: unrelated.length,
      byBrand,
      storageObjects: storage.usage.objects,
    };
    await fs.writeFile(
      path.join(DIRECTORY, "verification.json"),
      JSON.stringify(result, null, 2) + "\n",
      { mode: 0o600 },
    );
    return result;
  } finally {
    await c?.query("ROLLBACK").catch(() => {});
    await c?.end().catch(() => {});
  }
}
async function apply() {
  const { manifest, value, backup } = await files();
  assert.equal(args[1], value.sha256, "approval_digest_invalid");
  Object.assign(process.env, {
    ZUMA_ENVIRONMENT: "development",
    NODE_ENV: "development",
    ZUMA_DEV_PROJECT_REF: PROJECT,
  });
  let maintenance;
  try {
    maintenance = await connectAdministrative();
    await maintenance.query("BEGIN READ ONLY");
    await verifyDestination(maintenance, "postgres");
    await noActivity(maintenance);
    assert.deepEqual(await immutable(maintenance), backup.immutable);
    await maintenance.query("ROLLBACK");
  } finally {
    await maintenance?.end().catch(() => {});
  }
  const image = await fs.readFile(path.join(DIRECTORY, "placeholder.webp"));
  assert.equal(sha(image), manifest.placeholder.sha256);
  assert.equal(image.length, manifest.placeholder.bytes);
  const storage = await loadProductStorage(ROOT);
  if (
    !(await storage.verifyIfPresent(
      PROVISIONAL_PLACEHOLDER_KEY,
      manifest.placeholder.sha256,
      image.length,
    ))
  ) {
    await storage.upload(PROVISIONAL_PLACEHOLDER_KEY, image);
    await storage.verify(PROVISIONAL_PLACEHOLDER_KEY, manifest.placeholder.sha256, image.length);
  }
  const pool = new pg.Pool({
    ...(await configuration(false)),
    max: 1,
    application_name: "zuma_provisional_catalog",
  });
  pool.on("error", () => {});
  const verified = {
    connect: async () => {
      const c = await pool.connect();
      try {
        await verifyDestination(c, "zuma_app");
        return c;
      } catch (e) {
        c.release(true);
        throw e;
      }
    },
  };
  const repository = new ProvisionalCatalogRepository(verified);
  let created = 0,
    reused = 0;
  try {
    const rows = value.rows.filter((r) => r.eligible);
    for (let i = 0; i < rows.length; i += 25) {
      const result = await repository.seedBatch(backup.actor[0].user_id, rows.slice(i, i + 25), {
        url: photoUrl(PROVISIONAL_PLACEHOLDER_KEY),
        alt: "Imagen genérica · " + PROVISIONAL_LABEL,
      });
      created += result.created;
      reused += result.reused;
      console.log(
        JSON.stringify({
          phase: "batch",
          completed: Math.min(i + 25, rows.length),
          total: rows.length,
          ...result,
        }),
      );
    }
  } finally {
    await pool.end();
  }
  return { ...(await verify()), created, reused };
}
if (import.meta.main) {
  let phase = "preflight";
  try {
    assert(!process.env.VERCEL);
    assert(!process.env.GIT_INDEX_FILE);
    assert.equal(git("status", "--porcelain"), "");
    assert(["--plan", "--apply", "--verify"].includes(mode));
    assert(args.length === (mode === "--apply" ? 2 : args.length === 0 ? 0 : 1));
    await approvedMigrationSource();
    phase = mode;
    console.log(
      JSON.stringify(await (mode === "--plan" ? plan() : mode === "--verify" ? verify() : apply())),
    );
  } catch {
    console.log(
      JSON.stringify({
        code: 2,
        phase,
        reason: "provisional_operation_stopped",
        recoveryDirectory: "output/catalog-import/c18-2026/provisional-run-v1",
        retryAutomatically: false,
      }),
    );
    process.exitCode = 2;
  }
}
