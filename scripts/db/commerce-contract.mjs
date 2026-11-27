import assert from "node:assert/strict";
import { createHash } from "node:crypto";
export const commerceTables = {
  shop_configuration:
    "singleton,name,whatsapp,contact_email,city,checkout_enabled,announcement,hero_title,hero_text,updated_at",
  delivery_methods: "id,name,kind,instructions,fee_cents,is_active,updated_at",
  payment_methods: "id,name,kind,instructions,qr_url,is_active,updated_at",
  policy_documents: "id,slug,title,draft,updated_at",
  policy_versions: "id,document_id,version,title,content,published_at,administrator_id",
  inventory_balances: "variant_id,physical,reserved,minimum,updated_at",
  shop_orders:
    "id,number,operation_id,request_sha256,receipt_sha256,customer_name,phone,email,address,city,notes,status,reviewed_at,delivery_method_id,payment_method_id,delivery_snapshot,payment_snapshot,subtotal_cents,delivery_cents,total_cents,currency,policy_versions,promotional_consent,created_at,updated_at",
  shop_order_lines:
    "id,order_id,variant_id,product_name,variant_label,sku,availability_mode,quantity,unit_cents,total_cents",
  inventory_movements:
    "id,operation_id,request_sha256,variant_id,order_id,kind,previous_physical,physical,previous_reserved,reserved,reason,administrator_id,created_at",
  order_events: "id,order_id,operation_id,request_sha256,kind,note,administrator_id,created_at",
  manual_payments:
    "id,operation_id,order_id,method_id,amount_cents,reference,administrator_id,created_at",
  notification_outbox: "id,order_id,state,attempts,last_error,created_at,updated_at",
  checkout_rate_limits: "subject_sha256,action,window_start,hits",
};
export const mutableColumns = {
  shop_configuration:
    "name,whatsapp,contact_email,city,checkout_enabled,announcement,hero_title,hero_text,updated_at",
  delivery_methods: "name,kind,instructions,fee_cents,is_active,updated_at",
  payment_methods: "name,kind,instructions,qr_url,is_active,updated_at",
  policy_documents: "title,draft,updated_at",
  inventory_balances: "physical,reserved,minimum,updated_at",
  shop_orders: "status,reviewed_at,updated_at",
  notification_outbox: "state,attempts,last_error,updated_at",
  checkout_rate_limits: "hits",
};
export function verifyCommerceSource(source, marker) {
  const manifest = JSON.parse(marker);
  assert.equal(manifest.contractVersion, 5);
  assert.equal(
    createHash("sha256").update(source).digest("hex"),
    manifest.migrations["0005_commerce.sql"],
  );
  assert.deepEqual(
    [...source.matchAll(/CREATE TABLE zuma\.([a-z_]+)\s*\(/g)].map((m) => m[1]),
    Object.keys(commerceTables),
  );
  assert.equal((source.match(/^BEGIN;\r?$/gm) || []).length, 1);
  assert.equal((source.match(/^COMMIT;\r?$/gm) || []).length, 1);
  assert(!/^\s*(?:DROP|TRUNCATE|DELETE|ALTER|INSERT)\b/im.test(source.replace(/^--.*$/gm, "")));
  return source.replace(/^BEGIN;\r?\n/m, "").replace(/^COMMIT;\s*$/m, "");
}
export async function verifyCommerceStructure(
  query,
  definitions = commerceTables,
  updates = mutableColumns,
  expectedForeignKeys = 16,
) {
  const tables = Object.keys(definitions);
  const rows = (
    await query(
      `SELECT c.relname AS name,pg_get_userbyid(c.relowner) AS owner,c.relrowsecurity AS rls,c.relforcerowsecurity AS forced,ARRAY(SELECT a.attname::text FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped ORDER BY a.attnum) AS columns FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='zuma' AND c.relkind='r' AND c.relname=ANY($1::text[]) ORDER BY c.relname`,
      [tables],
    )
  ).rows;
  assert.equal(rows.length, tables.length);
  for (const row of rows) {
    assert.equal(row.owner, "postgres");
    assert.equal(row.rls, false);
    assert.equal(row.forced, false);
    assert.deepEqual(row.columns, definitions[row.name].split(","));
  }
  const invalid = (
    await query(
      `SELECT count(*)::int AS count FROM pg_constraint WHERE connamespace='zuma'::regnamespace AND conrelid=ANY(SELECT ('zuma.'||t)::regclass FROM unnest($1::text[])t) AND NOT convalidated`,
      [tables],
    )
  ).rows[0];
  assert.equal(invalid.count, 0);
  const indexes = (
    await query(
      `SELECT count(*)::int AS count FROM pg_index i JOIN pg_class c ON c.oid=i.indrelid WHERE c.relnamespace='zuma'::regnamespace AND c.relname=ANY($1::text[]) AND (NOT i.indisvalid OR NOT i.indisready)`,
      [tables],
    )
  ).rows[0];
  assert.equal(indexes.count, 0);
  const constraints = (
    await query(
      `SELECT c.relname AS name,con.contype AS type,pg_get_constraintdef(con.oid) AS definition FROM pg_constraint con JOIN pg_class c ON c.oid=con.conrelid WHERE con.connamespace='zuma'::regnamespace AND c.relname=ANY($1::text[]) ORDER BY c.relname,con.conname`,
      [tables],
    )
  ).rows;
  for (const table of tables) {
    assert.equal(constraints.filter((c) => c.name === table && c.type === "p").length, 1);
    assert(constraints.some((c) => c.name === table && c.type === "c"));
  }
  const permissions = (
    await query(
      `SELECT t.table_name AS table,a.column_name AS column,has_column_privilege('zuma_app',format('%I.%I',t.table_schema,t.table_name),a.column_name,'SELECT') AS read,has_column_privilege('zuma_app',format('%I.%I',t.table_schema,t.table_name),a.column_name,'INSERT') AS insert,has_column_privilege('zuma_app',format('%I.%I',t.table_schema,t.table_name),a.column_name,'UPDATE') AS update FROM information_schema.tables t JOIN information_schema.columns a ON a.table_schema=t.table_schema AND a.table_name=t.table_name WHERE t.table_schema='zuma' AND t.table_name=ANY($1::text[]) ORDER BY t.table_name,a.ordinal_position`,
      [tables],
    )
  ).rows;
  for (const p of permissions) {
    assert.equal(p.read, true);
    assert.equal(p.insert, true);
    assert.equal(p.update, (updates[p.table] ?? "").split(",").includes(p.column));
  }
  for (const table of tables) {
    const perms = (
      await query(
        `SELECT has_table_privilege('zuma_app',$1,'DELETE') AS delete,has_table_privilege('zuma_app',$1,'TRUNCATE') AS truncate,has_table_privilege('zuma_app',$1,'TRIGGER') AS trigger,has_table_privilege('zuma_app',$1,'REFERENCES') AS references`,
        ["zuma." + table],
      )
    ).rows[0];
    assert(Object.values(perms).every((v) => v === false));
  }
  const publicGrants = (
    await query(
      `SELECT count(*)::int AS count FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE c.relnamespace='zuma'::regnamespace AND c.relname=ANY($1::text[]) AND a.grantee=0`,
      [tables],
    )
  ).rows[0];
  assert.equal(publicGrants.count, 0);
  const unexpectedGrants = (
    await query(
      `SELECT count(*)::int AS count FROM (
    SELECT a.grantee,a.is_grantable FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE c.relnamespace='zuma'::regnamespace AND c.relname=ANY($1::text[])
    UNION ALL SELECT x.grantee,x.is_grantable FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid CROSS JOIN LATERAL aclexplode(CASE WHEN cardinality(a.attacl)>0 THEN a.attacl END) x WHERE c.relnamespace='zuma'::regnamespace AND c.relname=ANY($1::text[])
  ) p WHERE p.grantee NOT IN(SELECT oid FROM pg_roles WHERE rolname IN ('postgres','zuma_app')) OR (p.is_grantable AND p.grantee=(SELECT oid FROM pg_roles WHERE rolname='zuma_app'))`,
      [tables],
    )
  ).rows[0];
  assert.equal(unexpectedGrants.count, 0);
  const foreignKeys = constraints.filter((c) => c.type === "f");
  if (definitions === commerceTables) {
    const pricing = constraints.find(
      (c) =>
        c.name === "shop_order_lines" &&
        c.definition.replace(/[\s()]/g, "").includes("total_cents=quantity*unit_cents"),
    );
    assert(pricing, "No se verificó la igualdad monetaria del contrato 5");
    assert.equal(
      pricing.definition.replace(/\s/g, ""),
      "CHECK(((total_cents=(quantity*unit_cents))AND(total_cents<='999999999999'::bigint)))",
    );
  }
  assert.equal(foreignKeys.length, expectedForeignKeys);
  assert(
    foreignKeys.every((c) =>
      /REFERENCES (zuma\.)?[a-z_]+\([a-z_, ]+\) ON DELETE RESTRICT$/.test(c.definition),
    ),
  );
  return {
    tables: rows.length,
    columns: permissions.length,
    constraints: constraints.length,
    foreignKeys: foreignKeys.length,
    columnPrivilegesVerified: true,
    publicGrants: 0,
  };
}
