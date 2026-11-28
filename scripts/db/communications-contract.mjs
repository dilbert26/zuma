import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  controlsDefinitions,
  controlsMutableColumns,
  verifyControlsStructure,
} from "./commercial-controls-contract.mjs";
export const communicationTables = {
  admin_security_events: "id,administrator_id,kind,subject_sha256,created_at",
};
const definitions = {
  ...controlsDefinitions,
  notification_outbox:
    controlsDefinitions.notification_outbox +
    ",lease_id,lease_until,first_attempt_at,message,provider_id,retry_expired",
  ...communicationTables,
};
const updates = {
  ...controlsMutableColumns,
  notification_outbox:
    controlsMutableColumns.notification_outbox +
    ",lease_id,lease_until,first_attempt_at,message,provider_id,retry_expired",
};
export function verifyCommunicationsSource(source, marker) {
  const manifest = JSON.parse(marker);
  assert.equal(manifest.contractVersion, 7);
  assert.equal(
    createHash("sha256").update(source).digest("hex"),
    manifest.migrations["0007_communications.sql"],
  );
  assert.deepEqual(
    [...source.matchAll(/CREATE TABLE zuma\.([a-z_]+)\s*\(/g)].map((m) => m[1]),
    Object.keys(communicationTables),
  );
  assert.equal((source.match(/^BEGIN;\r?$/gm) || []).length, 1);
  assert.equal((source.match(/^COMMIT;\r?$/gm) || []).length, 1);
  assert(
    !/SECURITY\s+DEFINER|GRANT\s+ALL|CREATE\s+(?:ROLE|USER|DATABASE)|^\s*(?:DROP|TRUNCATE|DELETE|UPDATE)\b/im.test(
      source,
    ),
  );
  assert.equal((source.match(/CREATE FUNCTION /g) || []).length, 1);
  assert.equal((source.match(/CREATE TRIGGER /g) || []).length, 1);
  return source.replace(/^BEGIN;\r?\n/m, "").replace(/^COMMIT;\s*$/m, "");
}
export async function verifyCommunicationAuthPrivileges(query, enabled) {
  const columns = (
    await query(
      `SELECT table_name AS table,column_name AS column,has_column_privilege('zuma_app','zuma.'||table_name,column_name,'SELECT') AS read,has_column_privilege('zuma_app','zuma.'||table_name,column_name,'INSERT') AS insert,has_column_privilege('zuma_app','zuma.'||table_name,column_name,'UPDATE') AS update FROM information_schema.columns WHERE table_schema='zuma' AND table_name IN ('admin_auth_account','admin_auth_verification') ORDER BY table_name,ordinal_position`,
    )
  ).rows;
  const accountColumns =
    "id,account_id,provider_id,user_id,access_token,refresh_token,id_token,access_token_expires_at,refresh_token_expires_at,scope,password,created_at,updated_at".split(
      ",",
    );
  const verificationColumns = "id,identifier,value,expires_at,created_at,updated_at".split(",");
  assert.deepEqual(
    columns.filter((c) => c.table === "admin_auth_account").map((c) => c.column),
    accountColumns,
  );
  assert.deepEqual(
    columns.filter((c) => c.table === "admin_auth_verification").map((c) => c.column),
    verificationColumns,
  );
  for (const c of columns) {
    const account = c.table === "admin_auth_account";
    assert.equal(c.read, account || enabled);
    assert.equal(c.insert, !account && enabled);
    assert.equal(c.update, !!(account && enabled && ["password", "updated_at"].includes(c.column)));
  }
  for (const table of ["admin_auth_account", "admin_auth_verification"]) {
    const p = (
      await query(
        `SELECT has_table_privilege('zuma_app',$1,'DELETE') AS delete,has_table_privilege('zuma_app',$1,'TRUNCATE') AS truncate,has_table_privilege('zuma_app',$1,'TRIGGER') AS trigger,has_table_privilege('zuma_app',$1,'REFERENCES') AS references`,
        ["zuma." + table],
      )
    ).rows[0];
    assert.equal(p.delete, enabled && table === "admin_auth_verification");
    assert.equal(p.truncate, false);
    assert.equal(p.trigger, false);
    assert.equal(p.references, false);
  }
  const grants = (
    await query(`SELECT count(*)::int AS count FROM (
    SELECT a.grantee,a.is_grantable FROM pg_class c CROSS JOIN LATERAL aclexplode(COALESCE(c.relacl,acldefault('r',c.relowner))) a WHERE c.relnamespace='zuma'::regnamespace AND c.relname IN ('admin_auth_account','admin_auth_verification')
    UNION ALL SELECT x.grantee,x.is_grantable FROM pg_class c JOIN pg_attribute a ON a.attrelid=c.oid CROSS JOIN LATERAL aclexplode(CASE WHEN cardinality(a.attacl)>0 THEN a.attacl END)x WHERE c.relnamespace='zuma'::regnamespace AND c.relname IN ('admin_auth_account','admin_auth_verification')
  )g WHERE g.grantee NOT IN(SELECT oid FROM pg_roles WHERE rolname IN ('postgres','zuma_app')) OR (g.is_grantable AND g.grantee=(SELECT oid FROM pg_roles WHERE rolname='zuma_app'))`)
  ).rows[0];
  assert.equal(grants.count, 0);
}
export async function verifyCommunicationsStructure(query) {
  const result = await verifyControlsStructure(query, definitions, updates, 30);
  await verifyCommunicationAuthPrivileges(query, true);
  const f = (
    await query(
      `SELECT pg_get_userbyid(p.proowner) AS owner,p.prosecdef AS definer,p.proconfig AS configuration,p.prorettype::regtype::text AS returns,has_function_privilege('zuma_app',p.oid,'EXECUTE') AS execute,(SELECT count(*)::int FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner)))a WHERE a.grantee NOT IN(SELECT oid FROM pg_roles WHERE rolname IN ('postgres','zuma_app')) OR (a.is_grantable AND a.grantee=(SELECT oid FROM pg_roles WHERE rolname='zuma_app'))) AS unexpected FROM pg_proc p WHERE p.oid='zuma.record_password_change()'::regprocedure`,
    )
  ).rows[0];
  assert.equal(f.owner, "postgres");
  assert.equal(f.definer, false);
  assert.equal(f.returns, "trigger");
  assert.equal(f.execute, true);
  assert.equal(f.unexpected, 0);
  assert.deepEqual(
    f.configuration.map((v) => v.replace(/\s/g, "")),
    ["search_path=pg_catalog,zuma"],
  );
  const triggers = (
    await query(
      `SELECT t.tgenabled AS enabled,t.tgtype AS type,pg_get_triggerdef(t.oid) AS definition FROM pg_trigger t WHERE t.tgrelid='zuma.admin_auth_account'::regclass AND t.tgname='admin_auth_account_password_audit' AND NOT t.tgisinternal`,
    )
  ).rows;
  assert.equal(triggers.length, 1);
  assert.equal(triggers[0].enabled, "O");
  assert.equal(triggers[0].type, 17);
  assert(triggers[0].definition.includes("AFTER UPDATE OF password"));
  return { ...result, authenticationPrivilegesVerified: true, passwordAuditTransactional: true };
}
