import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  connectAdministrative,
  verifyDestination,
  verifyExtension,
  verifyStorage,
  PROJECT,
} from "./development-target.mjs";
import { ROOT } from "./prepare-inventory.mjs";
import {
  approvedMigrationSource,
  catalogState,
  verifyApprovalStructure,
  APPROVAL_TABLE,
  APPROVAL_MIGRATION_SHA,
  SOURCE_MIGRATION_SHA,
} from "./approval-contract.mjs";

export async function activateApprovals(apply = false) {
  assert(!process.env.VERCEL && process.env.ZUMA_ENVIRONMENT !== "production");
  let client,
    transaction = false,
    commitAttempted = false,
    commitConfirmed = false,
    rollbackConfirmed = false,
    phase = "source";
  const report = {
    projectRef: PROJECT,
    migrationSha256: APPROVAL_MIGRATION_SHA,
    mode: apply ? "apply" : "read_only",
  };
  try {
    const source = await approvedMigrationSource();
    client = await connectAdministrative();
    phase = "preflight";
    await client.query("BEGIN READ ONLY");
    transaction = true;
    await verifyDestination(client, "postgres");
    await verifyExtension(client, SOURCE_MIGRATION_SHA);
    const role = (
      await client.query(
        "SELECT r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolbypassrls,r.rolreplication,r.rolinherit,(SELECT count(*)::int FROM pg_auth_members WHERE member=r.oid) AS memberships,has_schema_privilege('zuma_app','zuma','CREATE') AS ddl FROM pg_roles r WHERE rolname='zuma_app'",
      )
    ).rows[0];
    assert(
      role &&
        role.memberships === 0 &&
        Object.entries(role)
          .filter(([k]) => k !== "memberships")
          .every(([, v]) => v === false),
    );
    assert.equal(
      (await client.query("SELECT to_regclass($1) IS NULL AS absent", ["zuma." + APPROVAL_TABLE]))
        .rows[0].absent,
      true,
      "approval_table_already_exists",
    );
    const before = await catalogState(client),
      storage = await verifyStorage(client);
    assert.equal(before.data.find((t) => t.name === "catalog_source_items").count, 1077);
    assert.equal(
      (
        await client.query(
          "SELECT count(*)::int AS count FROM zuma.catalog_source_items s JOIN zuma.products p ON p.id=s.product_id WHERE s.state='imported' AND p.status='draft'",
        )
      ).rows[0].count,
      1077,
    );
    await client.query("ROLLBACK");
    transaction = false;
    if (!apply) {
      return {
        code: 0,
        ...report,
        tlsBoth: "TLSv1.3",
        sourceVerified: true,
        existingTables: before.tables.length,
        runtimePrivilegesVerified: true,
      };
    }
    phase = "activity";
    const active = (
      await client.query(
        "SELECT count(*)::int AS count FROM pg_stat_activity s WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename IN ('postgres','zuma_app') AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL OR EXISTS(SELECT 1 FROM pg_locks l WHERE l.pid=s.pid AND l.locktype='advisory' AND l.granted))",
      )
    ).rows[0].count;
    assert.equal(active, 0, "incompatible_activity");
    phase = "transaction";
    await client.query("BEGIN");
    transaction = true;
    await client.query("SET LOCAL lock_timeout='2s'");
    await client.query("SET LOCAL statement_timeout='15s'");
    assert.equal(
      (
        await client.query(
          "SELECT pg_try_advisory_xact_lock(hashtextextended('zuma:catalog-approvals:1',0)) AS locked",
        )
      ).rows[0].locked,
      true,
    );
    await verifyDestination(client, "postgres");
    await client.query(
      "LOCK TABLE " + before.tables.map((t) => "zuma." + t).join(",") + " IN SHARE MODE",
    );
    assert.deepEqual(await catalogState(client), before, "preexisting_data_changed");
    const body = source.replace(/^BEGIN;\r?\n/m, "").replace(/^COMMIT;\s*$/m, "");
    await client.query(body);
    phase = "verification_before_commit";
    const structure = await verifyApprovalStructure(client);
    assert.deepEqual(await catalogState(client), before, "preexisting_data_changed");
    assert.equal(
      (await client.query("SELECT count(*)::int AS count FROM zuma.catalog_commercial_approvals"))
        .rows[0].count,
      0,
    );
    phase = "commit";
    commitAttempted = true;
    assert.equal((await client.query("COMMIT")).command, "COMMIT");
    transaction = false;
    commitConfirmed = true;
    await client.end();
    client = undefined;
    phase = "independent_verification";
    client = await connectAdministrative();
    await client.query("BEGIN READ ONLY");
    transaction = true;
    await verifyDestination(client, "postgres");
    assert.deepEqual(await verifyApprovalStructure(client), structure);
    assert.deepEqual(await catalogState(client), before, "preexisting_data_changed");
    assert.deepEqual(await verifyStorage(client), storage, "storage_changed");
    const tableCount = (
      await client.query("SELECT count(*)::int AS count FROM pg_tables WHERE schemaname='zuma'")
    ).rows[0].count;
    assert.equal(tableCount, 36);
    await client.query("ROLLBACK");
    transaction = false;
    return {
      code: 0,
      ...report,
      commitAttempted,
      commitConfirmed,
      independentVerification: true,
      tlsBoth: "TLSv1.3",
      contract: 7,
      extension: "commercial-approvals-v1",
      ...structure,
      tableCount,
      originalDrafts: 1077,
      existingDataIntact: true,
      storageUnchanged: true,
      originalState: before,
    };
  } catch (error) {
    if (transaction && client) {
      try {
        await client.query("ROLLBACK");
        rollbackConfirmed = true;
      } catch {
        rollbackConfirmed = false;
      }
    }
    return {
      code: 2,
      ...report,
      phase,
      reason:
        error instanceof assert.AssertionError
          ? "precondition_or_integrity_failed"
          : "operation_failed",
      assertion:
        error instanceof assert.AssertionError && /^[a-z_]+$/.test(error.message)
          ? error.message
          : undefined,
      commitAttempted,
      commitConfirmed,
      rollbackConfirmed,
      independentInspectionRequired: commitAttempted && !commitConfirmed,
    };
  } finally {
    await client?.end().catch(() => {});
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  assert(args.length === 0 || (args.length === 1 && args[0] === "--apply"));
  const result = await activateApprovals(args[0] === "--apply");
  const output = path.join(ROOT, "output/catalog-import/c18-2026/commercial-review");
  await mkdir(output, { recursive: true });
  await writeFile(
    path.join(output, args.length ? "activation-0009.json" : "preflight-0009.json"),
    JSON.stringify(result, null, 2) + "\n",
  );
  const { originalState, ...safe } = result;
  void originalState;
  console.log(JSON.stringify(safe));
  process.exitCode = result.code;
}
