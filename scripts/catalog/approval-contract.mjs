import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ROOT } from "./prepare-inventory.mjs";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "../../src/config/development-schema.ts";

export const APPROVAL_MIGRATION_SHA =
  "9c63107a2d23c5bf729f0273ea26d69cacb00686be4a033e85a1b21d101e47f6";
export const SOURCE_MIGRATION_SHA =
  "e2dedef60a34ea8ee8911f3bae539f499e967e82ac0b9849e776e09108f95ca5";
export const APPROVAL_MARKER = "zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula";
export const APPROVAL_TABLE = "catalog_commercial_approvals";
const sha = (value) => createHash("sha256").update(value).digest("hex");
export async function approvedMigrationSource() {
  const migrations = {
    ...JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER).migrations,
    "0008_catalog_sources.sql": SOURCE_MIGRATION_SHA,
    "0009_catalog_commercial_approvals.sql": APPROVAL_MIGRATION_SHA,
  };
  let source;
  for (const [name, expected] of Object.entries(migrations)) {
    const bytes = await readFile(path.join(ROOT, "src/db/migrations", name));
    assert.equal(sha(bytes), expected, "migration_integrity_failed");
    if (name.startsWith("0009")) {
      source = bytes.toString("utf8");
    }
  }
  assert(source?.startsWith("-- Extensión"));
  assert.equal((source.match(/^BEGIN;\r?$/gm) ?? []).length, 1);
  assert.equal((source.match(/^COMMIT;\s*$/gm) ?? []).length, 1);
  return source;
}
export async function catalogState(client) {
  const tables = (
    await client.query(
      "SELECT tablename FROM pg_tables WHERE schemaname='zuma' AND tablename<>$1 ORDER BY tablename",
      [APPROVAL_TABLE],
    )
  ).rows.map((r) => r.tablename);
  assert(
    tables.length === 35 && tables.every((t) => /^[a-z_]+$/.test(t)),
    "unexpected_existing_tables",
  );
  const data = (
    await client.query(
      tables
        .map(
          (table) =>
            `SELECT '${table}' AS name,count(*)::int AS count,encode(sha256(convert_to(coalesce(string_agg(encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex'),'' ORDER BY encode(sha256(convert_to(to_jsonb(t)::text,'UTF8')),'hex')),''),'UTF8')),'hex') AS sha256 FROM zuma.${table} t`,
        )
        .join(" UNION ALL ") + " ORDER BY name",
    )
  ).rows;
  const structure = (
    await client.query(
      `SELECT c.relname,c.relacl::text AS acl,obj_description(c.oid,'pg_class') AS comment,
    (SELECT jsonb_agg(jsonb_build_object('name',a.attname,'type',a.atttypid::regtype::text,'nullable',NOT a.attnotnull,'acl',a.attacl::text,'default',(SELECT pg_get_expr(d.adbin,d.adrelid) FROM pg_attrdef d WHERE d.adrelid=a.attrelid AND d.adnum=a.attnum)) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
    (SELECT jsonb_agg(jsonb_build_object('name',conname,'definition',pg_get_constraintdef(oid),'valid',convalidated) ORDER BY conname) FROM pg_constraint WHERE conrelid=c.oid) AS constraints,
    (SELECT jsonb_agg(jsonb_build_object('definition',pg_get_indexdef(indexrelid),'valid',indisvalid,'ready',indisready) ORDER BY indexrelid::regclass::text) FROM pg_index WHERE indrelid=c.oid) AS indexes
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='zuma' AND c.relname=ANY($1::text[]) ORDER BY c.relname`,
      [tables],
    )
  ).rows;
  return { tables, data, structureSha256: sha(JSON.stringify(structure)) };
}
export async function verifyApprovalStructure(client) {
  const table = "zuma." + APPROVAL_TABLE;
  const metadata = (
    await client.query(
      "SELECT obj_description(c.oid,'pg_class') AS marker,pg_get_userbyid(c.relowner) AS owner,c.relrowsecurity,EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) AS custom_trigger FROM pg_class c WHERE c.oid=$1::regclass",
      [table],
    )
  ).rows[0];
  assert.equal(metadata.marker, APPROVAL_MARKER);
  assert.equal(metadata.owner, "postgres");
  assert.equal(metadata.custom_trigger, false);
  assert.equal(metadata.relrowsecurity, false);
  const columns = (
    await client.query(
      "SELECT column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema='zuma' AND table_name=$1 ORDER BY ordinal_position",
      [APPROVAL_TABLE],
    )
  ).rows;
  assert.deepEqual(
    columns.map((c) => [c.column_name, c.data_type, c.is_nullable]),
    [
      ["source_id", "uuid", "NO"],
      ["operation_id", "uuid", "NO"],
      ["request_sha256", "text", "NO"],
      ["source_revision", "text", "NO"],
      ["administrator_id", "text", "NO"],
      ["variant_id", "uuid", "NO"],
      ["approved_photo_sha256", "text", "YES"],
      ["decision", "jsonb", "NO"],
      ["created_at", "timestamp with time zone", "NO"],
    ],
  );
  assert.equal(columns[8].column_default, "now()");
  assert(columns.slice(0, 8).every((c) => c.column_default === null));
  const constraints = (
    await client.query(
      `SELECT c.contype,c.convalidated,c.confdeltype,c.condeferrable,pg_get_constraintdef(c.oid) AS definition,
    (SELECT jsonb_agg(a.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num) AS columns
    FROM pg_constraint c WHERE c.conrelid=$1::regclass ORDER BY c.conname`,
      [table],
    )
  ).rows;
  assert(constraints.every((c) => c.convalidated && !c.condeferrable));
  for (const [type, count] of [
    ["p", 1],
    ["u", 2],
    ["f", 3],
    ["c", 4],
  ]) {
    assert.equal(constraints.filter((c) => c.contype === type).length, count);
  }
  assert.deepEqual(
    constraints.filter((c) => c.contype === "p").map((c) => c.columns),
    [["source_id"]],
  );
  assert.deepEqual(
    constraints
      .filter((c) => c.contype === "u")
      .map((c) => c.columns[0])
      .sort(),
    ["operation_id", "variant_id"],
  );
  for (const target of [
    "catalog_source_items(id)",
    "admin_identity(user_id)",
    "product_variants(id)",
  ]) {
    assert(
      constraints.some(
        (c) => c.contype === "f" && c.confdeltype === "r" && c.definition.includes(target),
      ),
    );
  }
  const checks = constraints
    .filter((c) => c.contype === "c")
    .map((c) => c.definition)
    .join(" ");
  for (const fragment of [
    "request_sha256",
    "source_revision",
    "approved_photo_sha256",
    "^[a-f0-9]{64}$",
    "8192",
    "identityConfirmed",
    "sourceId",
    "operationId",
    "revision",
    "IS DISTINCT FROM",
    "jsonb_typeof",
  ]) {
    assert(checks.includes(fragment), "approval_check_missing");
  }
  const indexes = (
    await client.query(
      `SELECT indisvalid,indisready,indisunique,(SELECT jsonb_agg(a.attname::text ORDER BY k.ord) FROM unnest(i.indkey::smallint[]) WITH ORDINALITY k(num,ord) JOIN pg_attribute a ON a.attrelid=i.indrelid AND a.attnum=k.num) AS columns FROM pg_index i WHERE i.indrelid=$1::regclass`,
      [table],
    )
  ).rows;
  assert.equal(indexes.length, 3);
  assert(indexes.every((i) => i.indisvalid && i.indisready && i.indisunique));
  assert.deepEqual(indexes.map((i) => i.columns[0]).sort(), [
    "operation_id",
    "source_id",
    "variant_id",
  ]);
  const privileges = (
    await client.query(
      `SELECT c.column_name,r.role,p.privilege,has_column_privilege(r.role,$1,c.column_name,p.privilege) AS allowed FROM information_schema.columns c CROSS JOIN (VALUES ('zuma_app'),('anon'),('authenticated'),('service_role')) r(role) CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(privilege) WHERE c.table_schema='zuma' AND c.table_name=$2`,
      [table, APPROVAL_TABLE],
    )
  ).rows;
  for (const p of privileges) {
    assert.equal(
      p.allowed,
      p.role === "zuma_app" &&
        (p.privilege === "SELECT" || (p.privilege === "INSERT" && p.column_name !== "created_at")),
      "unexpected_column_privilege",
    );
  }
  for (const role of ["zuma_app", "anon", "authenticated", "service_role"]) {
    assert.equal(
      (
        await client.query(
          "SELECT has_table_privilege($1,$2,'DELETE,TRUNCATE,TRIGGER,REFERENCES,UPDATE') AS elevated",
          [role, table],
        )
      ).rows[0].elevated,
      false,
    );
  }
  const publicAcl = (
    await client.query(
      "SELECT EXISTS(SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.oid=$1::regclass AND a.grantee=0) OR EXISTS(SELECT 1 FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a WHERE c.attrelid=$1::regclass AND a.grantee=0) AS allowed",
      [table],
    )
  ).rows[0].allowed;
  assert.equal(publicAcl, false);
  return {
    columns: columns.length,
    foreignKeys: 3,
    checks: 4,
    indexes: indexes.length,
    privilegeChecks: privileges.length,
  };
}
