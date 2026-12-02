import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

const sha = (b) => createHash("sha256").update(b).digest("hex");
function powershell(code, input, environment = {}) {
  return execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", code], {
    input,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 134217728,
    env: { ...process.env, ...environment },
  }).trim();
}
const entropy = "zuma-development:emdbwbiybqbotwdtlula:logical-backup-v1";
function crypt(input, decrypt = false) {
  assert.equal(process.platform, "win32");
  const operation = decrypt ? "Unprotect" : "Protect";
  const code = `$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$inputBytes=[Convert]::FromBase64String([Console]::In.ReadToEnd());$entropy=[Text.Encoding]::UTF8.GetBytes('${entropy}');$result=[Security.Cryptography.ProtectedData]::${operation}($inputBytes,$entropy,[Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Out.Write([Convert]::ToBase64String($result))`;
  return Buffer.from(powershell(code, input.toString("base64")), "base64");
}
/** Solo lectura. Cada fila se conserva en JSON textual de PostgreSQL, sin pérdidas numéricas. */
export async function namespaceState(client) {
  const metadata = (
    await client.query(`SELECT c.relname,pg_get_userbyid(c.relowner) AS owner,c.relacl::text,c.relrowsecurity,obj_description(c.oid,'pg_class') AS comment,
    (SELECT jsonb_agg(jsonb_build_object('name',a.attname::text,'type',a.atttypid::regtype::text,'notnull',a.attnotnull,'acl',a.attacl::text,'default',(SELECT pg_get_expr(d.adbin,d.adrelid) FROM pg_attrdef d WHERE d.adrelid=c.oid AND d.adnum=a.attnum)) ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped) AS columns,
    (SELECT jsonb_agg(jsonb_build_object('name',conname,'definition',pg_get_constraintdef(oid),'validated',convalidated) ORDER BY conname) FROM pg_constraint WHERE conrelid=c.oid) AS constraints,
    (SELECT jsonb_agg(jsonb_build_object('definition',pg_get_indexdef(indexrelid),'valid',indisvalid,'ready',indisready) ORDER BY indexrelid::regclass::text) FROM pg_index WHERE indrelid=c.oid) AS indexes,
    (SELECT jsonb_agg(pg_get_triggerdef(t.oid) ORDER BY t.tgname) FROM pg_trigger t WHERE t.tgrelid=c.oid AND NOT t.tgisinternal) AS triggers
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='zuma' AND c.relkind='r' ORDER BY c.relname`)
  ).rows;
  assert(metadata.length >= 36 && metadata.every((t) => /^[a-z_]+$/.test(t.relname)));
  const tables = {};
  for (const table of metadata) {
    const r = (
      await client.query(
        `SELECT count(*)::int AS count,coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text),'[]'::jsonb)::text AS data FROM zuma.${table.relname} t`,
      )
    ).rows[0];
    tables[table.relname] = { count: r.count, data: r.data, metadata: table };
  }
  const schema = (
    await client.query(
      "SELECT obj_description(oid,'pg_namespace') AS marker,nspacl::text,pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname='zuma'",
    )
  ).rows[0];
  const functions = (
    await client.query(
      "SELECT p.proname,pg_get_functiondef(p.oid) AS definition,p.proacl::text FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='zuma' AND p.prokind='f' ORDER BY p.proname,p.oid",
    )
  ).rows;
  return { schema, functions, tables };
}
export function preserveNamespace(before, after, newTables = []) {
  assert.deepEqual(after.schema, before.schema, "schema_marker_or_acl_changed");
  assert.deepEqual(after.functions, before.functions, "functions_changed");
  for (const [name, data] of Object.entries(before.tables)) {
    assert.deepEqual(after.tables[name], data, "existing_table_changed");
  }
  assert.deepEqual(
    Object.keys(after.tables)
      .filter((t) => !before.tables[t])
      .sort(),
    [...newTables].sort(),
    "unexpected_tables",
  );
}
export async function protectedStateBackup(root, state, migrations) {
  const folder = path.join(
    root,
    ".secrets",
    "backups",
    "0010-" + new Date().toISOString().replace(/[:.]/g, "-") + "-" + randomUUID(),
  );
  await fs.mkdir(folder, { recursive: true });
  powershell(
    "$ErrorActionPreference='Stop';$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;& icacls.exe $env:ZUMA_PRIVATE_BACKUP /inheritance:r /grant:r ('*'+$sid+':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' /Q | Out-Null;if($LASTEXITCODE -ne 0){throw 'acl_failed'};foreach($ace in (Get-Acl -LiteralPath $env:ZUMA_PRIVATE_BACKUP).Access){if($ace.AccessControlType -eq 'Allow' -and $ace.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18')){throw 'acl_invalid'}}",
    undefined,
    { ZUMA_PRIVATE_BACKUP: folder },
  );
  const payload = Buffer.from(
    JSON.stringify({
      format: "zuma-logical-backup-v1",
      projectRef: "emdbwbiybqbotwdtlula",
      createdAt: new Date().toISOString(),
      state,
      migrations,
    }),
  );
  const encrypted = crypt(payload),
    file = path.join(folder, "state.dpapi");
  await fs.writeFile(file, encrypted, { flag: "wx", mode: 0o600 });
  const verified = crypt(await fs.readFile(file), true);
  assert.equal(sha(verified), sha(payload), "backup_roundtrip_failed");
  const report = {
    format: "zuma-logical-backup-v1",
    encrypted: true,
    scope: "CurrentUser",
    aclRestricted: true,
    decryptionVerified: true,
    projectRef: "emdbwbiybqbotwdtlula",
    plainSha256: sha(payload),
    encryptedSha256: sha(encrypted),
    tables: Object.fromEntries(Object.entries(state.tables).map(([name, t]) => [name, t.count])),
    file: path.relative(root, file).replaceAll("\\", "/"),
  };
  await fs.writeFile(path.join(folder, "manifest.json"), JSON.stringify(report, null, 2), {
    flag: "wx",
    mode: 0o600,
  });
  payload.fill(0);
  verified.fill(0);
  return report;
}
/** Recuperación en memoria; no imprime ni restaura datos automáticamente. */
export async function readProtectedStateBackup(root, relative) {
  assert(/^\.secrets\/backups\/0010-[a-zA-Z0-9-]+\/state\.dpapi$/.test(relative));
  const file = path.resolve(root, relative),
    base = path.resolve(root, ".secrets/backups");
  assert(file.startsWith(base + path.sep));
  const actual = await fs.realpath(file);
  assert.equal(actual.toLowerCase(), file.toLowerCase());
  const info = await fs.lstat(file);
  assert(info.isFile() && !info.isSymbolicLink() && info.size < 134217728);
  const manifest = JSON.parse(
    await fs.readFile(path.join(path.dirname(file), "manifest.json"), "utf8"),
  );
  const encrypted = await fs.readFile(file);
  assert.equal(sha(encrypted), manifest.encryptedSha256);
  const raw = crypt(encrypted, true);
  try {
    assert.equal(sha(raw), manifest.plainSha256);
    const payload = JSON.parse(raw.toString("utf8"));
    assert.equal(payload.format, "zuma-logical-backup-v1");
    assert.equal(payload.projectRef, "emdbwbiybqbotwdtlula");
    return payload;
  } finally {
    raw.fill(0);
  }
}
