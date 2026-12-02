import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { approvedMigrationSource } from "./approval-contract.mjs";
import { ROOT } from "./prepare-inventory.mjs";
import path from "node:path";

export const UPDATE_MIGRATION_SHA =
  "6ebf269b7a786e3f038b05489e0211158841ae588901ef262202084453e01674";
export const UPDATE_TABLES = ["catalog_update_batches", "catalog_variant_updates"];
const marker = "zuma:catalog-updates:v1:emdbwbiybqbotwdtlula";
export async function reviewedUpdateMigration() {
  await approvedMigrationSource();
  const bytes = await readFile(
    path.join(ROOT, "src/db/migrations/0010_catalog_commercial_updates.sql"),
  );
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    UPDATE_MIGRATION_SHA,
    "migration_integrity_failed",
  );
  const source = bytes.toString("utf8");
  assert.equal((source.match(/^BEGIN;\r?$/gm) || []).length, 1);
  assert.equal((source.match(/^COMMIT;\s*$/gm) || []).length, 1);
  assert.doesNotMatch(
    source,
    /\b(?:ALTER TABLE|UPDATE zuma\.|DELETE FROM|TRUNCATE|DROP|INSERT INTO)\b/,
  );
  return source;
}
export async function verifyUpdateStructure(c, namespace = "zuma") {
  assert(namespace === "zuma" || /^zuma_acceptance_[a-f0-9]{32}$/.test(namespace));
  const specifications = {
    catalog_update_batches: {
      columns: [
        ["id", "uuid"],
        ["administrator_id", "text"],
        ["request_sha256", "text"],
        ["plan_sha256", "text"],
        ["payload", "jsonb"],
        ["confirmed_at", "timestamp with time zone"],
      ],
      fks: ["admin_identity(user_id)"],
      unique: [],
      checks: 3,
      indexes: 2,
    },
    catalog_variant_updates: {
      columns: [
        ["operation_id", "uuid"],
        ["batch_id", "uuid"],
        ["variant_id", "uuid"],
        ["version", "integer"],
        ["sku", "text"],
        ["intent", "text"],
        ["reason", "text"],
        ["before_data", "jsonb"],
        ["after_data", "jsonb"],
        ["proof", "jsonb"],
        ["created_at", "timestamp with time zone"],
      ],
      fks: ["catalog_update_batches(id)", "product_variants(id)"],
      unique: [
        ["batch_id", "variant_id"],
        ["variant_id", "version"],
      ],
      checks: 13,
      indexes: 4,
    },
  };
  const result = {};
  for (const [name, spec] of Object.entries(specifications)) {
    const qualified = namespace + "." + name;
    const meta = (
      await c.query(
        "SELECT obj_description(c.oid,'pg_class') AS marker,pg_get_userbyid(c.relowner) AS owner,c.relrowsecurity,EXISTS(SELECT 1 FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) AS custom_trigger FROM pg_class c WHERE c.oid=$1::regclass",
        [qualified],
      )
    ).rows[0];
    assert.equal(meta?.marker, marker);
    assert.equal(meta.owner, "postgres");
    assert.equal(meta.relrowsecurity, false);
    assert.equal(meta.custom_trigger, false);
    const columns = (
      await c.query(
        "SELECT column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema=$1 AND table_name=$2 ORDER BY ordinal_position",
        [namespace, name],
      )
    ).rows;
    assert.deepEqual(
      columns.map((col) => [col.column_name, col.data_type]),
      spec.columns,
    );
    for (const col of columns) {
      assert.equal(col.is_nullable, col.column_name === "proof" ? "YES" : "NO");
      assert.equal(
        col.column_default,
        ["confirmed_at", "created_at"].includes(col.column_name) ? "now()" : null,
      );
    }
    const constraints = (
      await c.query(
        `SELECT c.contype,c.convalidated,c.confdeltype,c.condeferrable,pg_get_constraintdef(c.oid) AS definition,
      (SELECT jsonb_agg(a.attname::text ORDER BY k.ord) FROM unnest(c.conkey) WITH ORDINALITY k(num,ord) JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attnum=k.num) AS columns
      FROM pg_constraint c WHERE c.conrelid=$1::regclass ORDER BY c.conname`,
        [qualified],
      )
    ).rows;
    assert(constraints.every((v) => v.convalidated && !v.condeferrable));
    for (const [type, count] of [
      ["p", 1],
      ["u", spec.unique.length],
      ["f", spec.fks.length],
      ["c", spec.checks],
    ]) {
      assert.equal(constraints.filter((c) => c.contype === type).length, count, "constraint_count");
    }
    assert.deepEqual(constraints.filter((c) => c.contype === "p")[0].columns, [spec.columns[0][0]]);
    for (const u of spec.unique) {
      assert(
        constraints.some(
          (c) => c.contype === "u" && JSON.stringify(c.columns) === JSON.stringify(u),
        ),
      );
    }
    for (const fk of spec.fks) {
      assert(
        constraints.some(
          (c) => c.contype === "f" && c.confdeltype === "r" && c.definition.includes(fk),
        ),
      );
    }
    const checks = constraints
      .filter((c) => c.contype === "c")
      .map((c) => c.definition)
      .join(" ");
    for (const fragment of name === "catalog_update_batches"
      ? ["request_sha256", "plan_sha256", "payload", "2000000", "250", "valuesConfirmed"]
      : [
          "before_data",
          "after_data",
          "proof",
          "reserved",
          "variantId",
          "productId",
          "COMERCIAL_DEFINITIVO",
          "999999999999",
          "1000000",
          "dataState",
        ]) {
      assert(checks.includes(fragment), "check_missing");
    }
    const indexes = (
      await c.query("SELECT indisvalid,indisready FROM pg_index WHERE indrelid=$1::regclass", [
        qualified,
      ])
    ).rows;
    assert.equal(indexes.length, spec.indexes);
    assert(indexes.every((i) => i.indisvalid && i.indisready));
    const privileges = (
      await c.query(
        "SELECT a.attname::text AS column,r.role,p.privilege,has_column_privilege(r.role,$1,a.attname,p.privilege) AS allowed FROM pg_attribute a CROSS JOIN (VALUES ('zuma_app'),('anon'),('authenticated'),('service_role')) r(role) CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(privilege) WHERE a.attrelid=$1::regclass AND a.attnum>0 AND NOT a.attisdropped",
        [qualified],
      )
    ).rows;
    for (const p of privileges) {
      assert.equal(
        p.allowed,
        p.role === "zuma_app" &&
          (p.privilege === "SELECT" ||
            (p.privilege === "INSERT" && p.column !== columns.at(-1).column_name)),
        "column_privilege",
      );
    }
    for (const role of ["zuma_app", "anon", "authenticated", "service_role"]) {
      assert.equal(
        (
          await c.query(
            "SELECT has_table_privilege($1,$2,'DELETE,TRUNCATE,TRIGGER,REFERENCES,UPDATE') AS allowed",
            [role, qualified],
          )
        ).rows[0].allowed,
        false,
        "table_privilege",
      );
    }
    const publicAcl = (
      await c.query(
        "SELECT EXISTS(SELECT 1 FROM pg_class c CROSS JOIN LATERAL aclexplode(c.relacl) a WHERE c.oid=$1::regclass AND a.grantee=0) OR EXISTS(SELECT 1 FROM pg_attribute c CROSS JOIN LATERAL aclexplode(c.attacl) a WHERE c.attrelid=$1::regclass AND a.grantee=0) AS allowed",
        [qualified],
      )
    ).rows[0].allowed;
    assert.equal(publicAcl, false);
    result[name] = {
      columns: columns.length,
      foreignKeys: spec.fks.length,
      checks: spec.checks,
      indexes: indexes.length,
      privilegeChecks: privileges.length,
    };
  }
  return result;
}
