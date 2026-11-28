import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { parseEnv } from "node:util";
import { TLSSocket } from "node:tls";
import pg from "pg";
import { readDevelopmentFile } from "../../src/lib/development-files.ts";
import { provisioningConnectionConfig } from "../../src/services/auth/provision-administrator.ts";
import { developmentPoolConfig } from "../../src/config/development-database.ts";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "../../src/config/development-schema.ts";
import { ROOT } from "./prepare-inventory.mjs";

export const PROJECT = "emdbwbiybqbotwdtlula";
export const extensionTables = ["catalog_import_batches", "catalog_source_items"];
export const sha = (value) => createHash("sha256").update(value).digest("hex");
export async function configuration(administrative) {
  const environment = parseEnv(
    await readDevelopmentFile(
      ROOT,
      administrative ? ".env.zuma-development.local" : ".env.zuma-admin.local",
      16384,
    ),
  );
  if (!administrative) {
    assert.equal(environment.ZUMA_DEV_PROJECT_REF, PROJECT);
  }
  const ca = await readDevelopmentFile(ROOT, ".secrets/zuma-development-ca.crt", 65536);
  const input = {
    projectRef: PROJECT,
    connectionUrl: administrative
      ? environment.ZUMA_DEV_ADMIN_URL
      : environment.ZUMA_DEV_RUNTIME_URL,
    ca,
  };
  const options = administrative
    ? provisioningConnectionConfig(input)
    : developmentPoolConfig({ ...input, environment: "development" });
  return {
    ...options,
    application_name: "zuma_catalog_import",
    options:
      "-c search_path=zuma -c statement_timeout=15000 -c lock_timeout=2000 -c idle_in_transaction_session_timeout=15000",
  };
}

export async function verifyDestination(client, role) {
  const stream = client.connection?.stream;
  assert(
    stream instanceof TLSSocket &&
      stream.encrypted &&
      stream.authorized &&
      stream.getProtocol() === "TLSv1.3",
    "tls_invalid",
  );
  const row = (
    await client.query(
      "SELECT current_database() AS database,current_user AS role,pg_get_userbyid(n.nspowner) AS owner,obj_description(n.oid,'pg_namespace') AS marker,s.ssl,s.version FROM pg_namespace n CROSS JOIN pg_stat_ssl s WHERE n.nspname='zuma' AND s.pid=pg_backend_pid()",
    )
  ).rows[0];
  assert(
    row &&
      row.database === "postgres" &&
      row.role === role &&
      row.owner === "postgres" &&
      row.ssl === true &&
      row.version === "TLSv1.3",
    "destination_invalid",
  );
  assert.deepEqual(JSON.parse(row.marker), JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER));
}
export async function connectAdministrative() {
  const client = new pg.Client(await configuration(true));
  client.on("error", () => {});
  try {
    await client.connect();
    await verifyDestination(client, "postgres");
    return client;
  } catch {
    await client.end().catch(() => {});
    throw new Error("administrative_connection_failed");
  }
}

/** Solo huellas irreversibles y cantidades; nunca devuelve filas ni datos personales. */
export async function snapshot(client) {
  const tables = (
    await client.query("SELECT tablename FROM pg_tables WHERE schemaname='zuma' ORDER BY tablename")
  ).rows.map((r) => r.tablename);
  const result = {};
  for (const table of tables) {
    assert(/^[a-z_]+$/.test(table));
    const rows = (
      await client.query(
        `SELECT encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex') AS hash,count(*)::int AS copies FROM zuma.${table} t GROUP BY 1 ORDER BY 1`,
      )
    ).rows;
    const structure = (
      await client.query(
        "SELECT a.attname,a.atttypid::regtype::text AS type,a.attnotnull,a.attacl::text,(SELECT pg_get_expr(d.adbin,d.adrelid) FROM pg_attrdef d WHERE d.adrelid=a.attrelid AND d.adnum=a.attnum) AS default_value FROM pg_attribute a WHERE a.attrelid=$1::regclass AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum",
        ["zuma." + table],
      )
    ).rows;
    const constraints = (
      await client.query(
        "SELECT conname,pg_get_constraintdef(oid) AS definition,convalidated FROM pg_constraint WHERE conrelid=$1::regclass ORDER BY conname",
        ["zuma." + table],
      )
    ).rows;
    const indexes = (
      await client.query(
        "SELECT indexname,indexdef FROM pg_indexes WHERE schemaname='zuma' AND tablename=$1 ORDER BY indexname",
        [table],
      )
    ).rows;
    const acl = (
      await client.query("SELECT relacl::text FROM pg_class WHERE oid=$1::regclass", [
        "zuma." + table,
      ])
    ).rows;
    result[table] = {
      rows,
      structure: sha(JSON.stringify({ structure, constraints, indexes, acl })),
      count: rows.reduce((s, r) => s + r.copies, 0),
    };
  }
  return result;
}
export function preserve(before, after, allowNew = false) {
  for (const [table, entry] of Object.entries(before)) {
    assert(
      after[table] && entry.structure === after[table].structure,
      "existing_structure_changed",
    );
    for (const row of entry.rows) {
      assert(
        after[table].rows.some((r) => r.hash === row.hash && r.copies >= row.copies),
        "existing_data_changed",
      );
    }
    if (
      !allowNew ||
      !["products", "brands", "categories", "product_photos", ...extensionTables].includes(table)
    ) {
      assert.equal(after[table].count, entry.count, "unrelated_data_changed");
    }
  }
}
export async function verifyStorage(client) {
  const buckets = (
    await client.query(
      "SELECT id,public,file_size_limit,allowed_mime_types::text[] AS mime FROM storage.buckets WHERE id='zuma-product-images'",
    )
  ).rows;
  assert.equal(buckets.length, 1);
  const bucket = buckets[0];
  assert(bucket.public === true && Number(bucket.file_size_limit) === 5000000);
  assert.deepEqual(bucket.mime, ["image/webp"]);
  const policies = (
    await client.query(
      "SELECT tablename,policyname,permissive,roles::text[],cmd,qual,with_check FROM pg_policies WHERE schemaname='storage' AND tablename IN ('objects','buckets') ORDER BY tablename,policyname",
    )
  ).rows;
  // No crear ni interpretar permisivamente políticas de escritura preexistentes.
  assert(!policies.some((p) => p.cmd !== "SELECT"), "storage_write_policy_requires_review");
  const usage = (
    await client.query(
      "SELECT count(*)::int AS objects,coalesce(sum((metadata->>'size')::bigint),0)::text AS bytes FROM storage.objects WHERE bucket_id='zuma-product-images'",
    )
  ).rows[0];
  return { bucket, policySha256: sha(JSON.stringify(policies)), usage };
}
export async function verifyExtension(client, migrationSha) {
  const expected = {
    catalog_import_batches: [
      "id:uuid",
      "manifest_sha256:text",
      "campaign:text",
      "project_ref:text",
      "operator_id:text",
      "documents:jsonb",
      "rights_confirmed:boolean",
      "created_at:timestamp with time zone",
    ],
    catalog_source_items: [
      "id:uuid",
      "batch_id:uuid",
      "identity_sha256:text",
      "request_sha256:text",
      "brand:text",
      "commercial_code:text",
      "product_id:uuid",
      "variant_id:uuid",
      "sale_unit:text",
      "net_quantity:numeric",
      "net_unit:text",
      "piece_count:integer",
      "specifications:jsonb",
      "evidence:jsonb",
      "state:text",
      "photo_id:uuid",
      "lease_id:uuid",
      "lease_until:timestamp with time zone",
      "created_at:timestamp with time zone",
      "updated_at:timestamp with time zone",
    ],
  };
  const insert = {
    catalog_import_batches: [
      "id",
      "manifest_sha256",
      "campaign",
      "project_ref",
      "operator_id",
      "documents",
      "rights_confirmed",
    ],
    catalog_source_items: [
      "id",
      "batch_id",
      "identity_sha256",
      "request_sha256",
      "brand",
      "commercial_code",
      "product_id",
      "sale_unit",
      "net_quantity",
      "net_unit",
      "piece_count",
      "specifications",
      "evidence",
      "state",
      "photo_id",
      "lease_id",
      "lease_until",
    ],
  };
  for (const table of extensionTables) {
    const cols = (
      await client.query(
        "SELECT column_name,data_type,numeric_precision,numeric_scale FROM information_schema.columns WHERE table_schema='zuma' AND table_name=$1 ORDER BY ordinal_position",
        [table],
      )
    ).rows;
    assert.deepEqual(
      cols.map((r) => r.column_name + ":" + r.data_type),
      expected[table],
    );
    for (const column of cols) {
      for (const privilege of ["SELECT", "INSERT", "UPDATE", "REFERENCES"]) {
        const allowed =
          privilege === "SELECT" ||
          (privilege === "INSERT" && insert[table].includes(column.column_name)) ||
          (privilege === "UPDATE" &&
            table === "catalog_source_items" &&
            ["state", "lease_id", "lease_until", "updated_at"].includes(column.column_name));
        assert.equal(
          (
            await client.query("SELECT has_column_privilege('zuma_app',$1,$2,$3) AS allowed", [
              "zuma." + table,
              column.column_name,
              privilege,
            ])
          ).rows[0].allowed,
          allowed,
        );
      }
    }
    const acl = (
      await client.query(
        "SELECT has_table_privilege('zuma_app',$1,'SELECT') AS read,has_table_privilege('zuma_app',$1,'DELETE,TRUNCATE,TRIGGER,REFERENCES') AS elevated,EXISTS(SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.oid=$1::regclass AND a.grantee=0) OR EXISTS(SELECT 1 FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a WHERE c.attrelid=$1::regclass AND a.grantee=0) AS public_access",
        ["zuma." + table],
      )
    ).rows[0];
    assert(acl.read && !acl.elevated && !acl.public_access);
    const constraints = (
      await client.query(
        "SELECT contype,convalidated,confdeltype,pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid=$1::regclass",
        ["zuma." + table],
      )
    ).rows;
    assert(constraints.every((c) => c.convalidated));
    assert.equal(
      constraints.filter((c) => c.contype === "f").length,
      table === "catalog_import_batches" ? 1 : 4,
    );
    assert(constraints.filter((c) => c.contype === "f").every((c) => c.confdeltype === "r"));
    assert.equal(
      constraints.filter((c) => c.contype === "c").length,
      table === "catalog_import_batches" ? 5 : 15,
    );
    const invalid = (
      await client.query(
        "SELECT count(*)::int AS count FROM pg_index WHERE indrelid=$1::regclass AND (NOT indisvalid OR NOT indisready)",
        ["zuma." + table],
      )
    ).rows[0].count;
    assert.equal(invalid, 0);
  }
  const marker = (
    await client.query(
      "SELECT obj_description('zuma.catalog_source_items'::regclass,'pg_class') AS marker",
    )
  ).rows[0].marker;
  assert.equal(marker, `zuma:catalog-sources:v1:${PROJECT}:${migrationSha}`);
}
