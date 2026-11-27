import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseEnv } from "node:util";
import { TLSSocket } from "node:tls";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { readDevelopmentFile } from "../../src/lib/development-files.ts";
import { provisioningConnectionConfig } from "../../src/services/auth/provision-administrator.ts";
import {
  DEVELOPMENT_CREATION_SCHEMA_MARKER,
  DEVELOPMENT_COMMERCE_SCHEMA_MARKER,
  DEVELOPMENT_CONTROLS_SCHEMA_MARKER,
} from "../../src/config/development-schema.ts";
import {
  commerceTables,
  verifyCommerceSource,
  verifyCommerceStructure,
} from "./commerce-contract.mjs";
import {
  controlTables,
  verifyControlsSource,
  verifyControlsStructure,
} from "./commercial-controls-contract.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const schemaQuery =
  "SELECT obj_description(n.oid,'pg_namespace') AS marker,pg_get_userbyid(n.nspowner) AS owner,current_database() AS database,current_user AS role,s.ssl,s.version FROM pg_namespace n CROSS JOIN pg_stat_ssl s WHERE n.nspname='zuma' AND s.pid=pg_backend_pid()";
async function connect() {
  const environment = parseEnv(
    await readDevelopmentFile(root, ".env.zuma-development.local", 16384),
  );
  const ca = await readDevelopmentFile(root, ".secrets/zuma-development-ca.crt", 65536);
  const config = provisioningConnectionConfig({
    projectRef: "emdbwbiybqbotwdtlula",
    connectionUrl: environment.ZUMA_DEV_ADMIN_URL,
    ca,
  });
  const client = new pg.Client({
    ...config,
    application_name: "zuma_commerce_migration",
    options:
      "-c search_path=zuma -c statement_timeout=15000 -c lock_timeout=2000 -c idle_in_transaction_session_timeout=30000",
  });
  client.on("error", () => {});
  try {
    await client.connect();
  } catch {
    await client.end().catch(() => {});
    throw new Error("connection_unavailable");
  }
  return { client, config };
}
async function destination(client, config, expected) {
  const stream = client.connection?.stream,
    parameters = client.connectionParameters;
  assert(
    stream instanceof TLSSocket &&
      stream.encrypted &&
      stream.authorized &&
      stream.getProtocol() === "TLSv1.3",
  );
  for (const key of ["host", "port", "user", "database"]) {
    assert.equal(parameters[key], config[key]);
  }
  const row = (await client.query(schemaQuery)).rows[0];
  assert.equal(row.database, "postgres");
  assert.equal(row.role, "postgres");
  assert.equal(row.owner, "postgres");
  assert.equal(row.ssl, true);
  assert.equal(row.version, "TLSv1.3");
  assert.equal(row.marker, expected);
}
async function snapshots(client, tables, controls = false) {
  const output = {};
  for (const name of tables) {
    assert(/^[a-z_]+$/.test(name));
    output[name] = {
      data: (
        await client.query(
          `SELECT count(*)::int AS count,encode(sha256(convert_to(coalesce(string_agg(${controls && ["shop_orders", "shop_order_lines"].includes(name) ? "(to_jsonb(t)-'current_revision_id'-'promotion_snapshot'-'discount_cents')::text" : "row_to_json(t)::text"},E'\n' ORDER BY ${controls && ["shop_orders", "shop_order_lines"].includes(name) ? "(to_jsonb(t)-'current_revision_id'-'promotion_snapshot'-'discount_cents')::text" : "row_to_json(t)::text"}),''),'UTF8')),'hex') AS fingerprint FROM zuma.${name} t`,
        )
      ).rows[0],
      columns: (
        await client.query(
          "SELECT column_name,data_type,udt_name,is_nullable,column_default FROM information_schema.columns WHERE table_schema='zuma' AND table_name=$1 AND (NOT $2 OR NOT (table_name='shop_orders' AND column_name='current_revision_id' OR table_name='shop_order_lines' AND column_name IN ('promotion_snapshot','discount_cents'))) ORDER BY ordinal_position",
          [name, controls],
        )
      ).rows,
      constraints: (
        await client.query(
          "SELECT conname,pg_get_constraintdef(oid) AS definition,convalidated FROM pg_constraint WHERE conrelid=$1::regclass AND (NOT $2 OR conname NOT IN ('shop_orders_current_revision_fk','shop_order_lines_promotion_snapshot_check','shop_order_lines_check','shop_order_lines_pricing_check')) ORDER BY conname",
          ["zuma." + name, controls],
        )
      ).rows,
      indexes: (
        await client.query(
          "SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='zuma' AND tablename=$1 ORDER BY indexname",
          [name],
        )
      ).rows,
      acl: (
        await client.query("SELECT relacl::text FROM pg_class WHERE oid=$1::regclass", [
          "zuma." + name,
        ])
      ).rows,
    };
  }
  return output;
}
async function verifyRuntime(client) {
  const row = (
    await client.query(
      "SELECT rolsuper,rolcreatedb,rolcreaterole,rolbypassrls,rolreplication,rolinherit,(SELECT count(*)::int FROM pg_auth_members WHERE member=r.oid) AS memberships,has_schema_privilege('zuma_app','zuma','CREATE') AS create_schema FROM pg_roles r WHERE rolname='zuma_app'",
    )
  ).rows[0];
  assert(row);
  assert.equal(row.memberships, 0);
  for (const key of Object.keys(row).filter((k) => k !== "memberships")) {
    assert.equal(row[key], false);
  }
}
async function activity(client) {
  const result = await client.query(
    "SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND usename IN ('postgres','zuma_app') AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL)",
  );
  assert.equal(result.rows[0].count, 0, "Actividad incompatible: no se finalizan sesiones ajenas");
}
/** --apply requiere autorización específica del propietario. Sin argumentos: solo lectura. */
async function main() {
  let client,
    config,
    begun = false,
    commitAttempted = false,
    commitConfirmed = false,
    rollbackConfirmed = false,
    phase = "configuration";
  const args = process.argv.slice(2),
    controls = args.includes("--controls"),
    apply = args.includes("--apply");
  const expectedMarker = controls
    ? DEVELOPMENT_COMMERCE_SCHEMA_MARKER
    : DEVELOPMENT_CREATION_SCHEMA_MARKER;
  const targetMarker = controls
    ? DEVELOPMENT_CONTROLS_SCHEMA_MARKER
    : DEVELOPMENT_COMMERCE_SCHEMA_MARKER;
  const newTables = controls ? controlTables : commerceTables,
    verify = controls ? verifyControlsStructure : verifyCommerceStructure;
  if (
    new Set(args).size !== args.length ||
    args.some((a) => !["--apply", "--controls"].includes(a))
  ) {
    console.log(JSON.stringify({ code: 2, phase, reason: "arguments_invalid" }));
    process.exitCode = 2;
    return;
  }
  try {
    const source = await readDevelopmentFile(
      root,
      "src/db/migrations/" + (controls ? "0006_commercial_controls.sql" : "0005_commerce.sql"),
      65536,
    );
    const body = controls
      ? verifyControlsSource(source, targetMarker)
      : verifyCommerceSource(source, targetMarker);
    for (const [name, hash] of Object.entries(JSON.parse(expectedMarker).migrations)) {
      assert.equal(
        createHash("sha256")
          .update(await readDevelopmentFile(root, "src/db/migrations/" + name, 65536))
          .digest("hex"),
        hash,
      );
    }
    ({ client, config } = await connect());
    phase = "preflight";
    await client.query("BEGIN READ ONLY");
    begun = true;
    await destination(client, config, expectedMarker);
    await verifyRuntime(client);
    const beforeTables = (
      await client.query(
        "SELECT tablename FROM pg_tables WHERE schemaname='zuma' ORDER BY tablename",
      )
    ).rows.map((r) => r.tablename);
    assert.equal(beforeTables.length, controls ? 26 : 13);
    assert(beforeTables.every((t) => !Object.hasOwn(newTables, t)));
    if (controls) {
      await verifyCommerceStructure(client.query.bind(client));
    }
    await client.query("ROLLBACK");
    begun = false;
    await activity(client);
    if (!apply) {
      await client.end();
      client = undefined;
      console.log(
        JSON.stringify({
          code: 0,
          mode: "read_only",
          projectRef: "emdbwbiybqbotwdtlula",
          contract: controls ? 5 : 4,
          existingTables: beforeTables.length,
          sourceVerified: true,
          tlsBoth: "TLSv1.3",
          runtimePrivilegesVerified: true,
          connectionClosed: true,
        }),
      );
      return;
    }
    phase = "transaction";
    await destination(client, config, expectedMarker);
    await client.query("BEGIN");
    begun = true;
    assert.equal(
      (
        await client.query("SELECT pg_try_advisory_xact_lock(928431,$1) AS locked", [
          controls ? 6 : 5,
        ])
      ).rows[0].locked,
      true,
    );
    await destination(client, config, expectedMarker);
    await client.query(
      "LOCK TABLE " + beforeTables.map((t) => "zuma." + t).join(",") + " IN SHARE MODE",
    );
    const before = await snapshots(client, beforeTables, controls);
    await client.query(body);
    phase = "structure";
    const verified = await verify(client.query.bind(client));
    await verifyRuntime(client);
    assert.deepEqual(await snapshots(client, beforeTables, controls), before);
    if (controls) {
      assert.equal(
        (
          await client.query(
            "SELECT count(*)::int AS count FROM zuma.shop_orders WHERE current_revision_id IS NOT NULL",
          )
        ).rows[0].count,
        0,
      );
      assert.equal(
        (
          await client.query(
            "SELECT count(*)::int AS count FROM zuma.shop_order_lines WHERE promotion_snapshot IS NOT NULL OR discount_cents<>0",
          )
        ).rows[0].count,
        0,
      );
    }
    for (const table of Object.keys(newTables)) {
      assert.equal(
        (await client.query(`SELECT count(*)::int AS count FROM zuma.${table}`)).rows[0].count,
        0,
      );
    }
    phase = "marker";
    await destination(client, config, expectedMarker);
    const comment = (
      await client.query("SELECT format('COMMENT ON SCHEMA zuma IS %L',$1::text) AS sql", [
        targetMarker,
      ])
    ).rows[0].sql;
    await client.query(comment);
    await destination(client, config, targetMarker);
    phase = "commit";
    commitAttempted = true;
    assert.equal((await client.query("COMMIT")).command, "COMMIT");
    begun = false;
    commitConfirmed = true;
    await client.end();
    client = undefined;
    phase = "independent_verification";
    ({ client, config } = await connect());
    await client.query("BEGIN READ ONLY");
    begun = true;
    await destination(client, config, targetMarker);
    await verify(client.query.bind(client));
    await verifyRuntime(client);
    assert.deepEqual(await snapshots(client, beforeTables, controls), before);
    await client.query("ROLLBACK");
    begun = false;
    await client.end();
    client = undefined;
    console.log(
      JSON.stringify({
        code: 0,
        projectRef: "emdbwbiybqbotwdtlula",
        commitAttempted,
        commitConfirmed,
        contract: controls ? 6 : 5,
        verified,
        previousDataAndStructuresIntact: true,
        newTablesEmpty: true,
        connectionClosed: true,
      }),
    );
  } catch {
    if (begun && !commitAttempted && client) {
      try {
        await client.query("ROLLBACK");
        rollbackConfirmed = true;
      } catch {}
    }
    console.log(
      JSON.stringify({
        code: 2,
        phase,
        commitAttempted,
        commitConfirmed,
        rollbackConfirmed,
        reason:
          commitAttempted && !commitConfirmed
            ? "commit_outcome_uncertain_do_not_retry"
            : "migration_not_verified_do_not_retry",
      }),
    );
    process.exitCode = 2;
  } finally {
    if (client) {
      await client.end().catch(() => {
        process.exitCode = 2;
      });
    }
  }
}
if (import.meta.main) {
  await main();
}
