import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  AUTH_SCHEMA_MARKER,
  CATALOG_TABLES,
  AUTH_TABLES,
  MIGRATIONS,
  resolveSchemaContract,
  verifyMigrationSource,
  expectedRuntimePrivileges,
  verifyRuntimePrivilege,
} from "../integration/schema-contract.mjs";
import { removeCreatedCatalogRows } from "../integration/catalog-cleanup.mjs";

const schema = () => ({ marker: AUTH_SCHEMA_MARKER, owner: "postgres" });
const allTables = () => [...CATALOG_TABLES, ...AUTH_TABLES];
const ledger = () => ({ brands: [], categories: [], products: [], product_variants: [] });

test("contrato: reconoce las cuatro tablas previas y las once de autenticación", () => {
  const old = {
    purpose: "zuma-development",
    projectRef: "emdbwbiybqbotwdtlula",
    migrationSha256: MIGRATIONS["0001_catalog.sql"],
  };
  assert.equal(
    resolveSchemaContract({ owner: "postgres", marker: JSON.stringify(old) }, CATALOG_TABLES)
      .version,
    1,
  );
  assert.equal(resolveSchemaContract(schema(), allTables()).version, 2);
});

test("contrato: no acepta tablas, huellas, proyectos o propietarios ajenos", () => {
  for (const [record, tables] of [
    [schema(), allTables().slice(1)],
    [schema(), [...allTables(), "other_service"]],
    [{ ...schema(), owner: "zuma_app" }, allTables()],
    [
      {
        ...schema(),
        marker: AUTH_SCHEMA_MARKER.replace("emdbwbiybqbotwdtlula", "abcdefghijklmnopqrst"),
      },
      allTables(),
    ],
    [
      {
        ...schema(),
        marker: AUTH_SCHEMA_MARKER.replace(
          MIGRATIONS["0002_administration_auth.sql"],
          "a".repeat(64),
        ),
      },
      allTables(),
    ],
    [null, allTables()],
  ]) {
    assert.throws(() => resolveSchemaContract(record, tables), /schema_contract_unverified/);
  }
});

test("contrato: las huellas revisadas corresponden exactamente a las migraciones locales", async () => {
  for (const name of Object.keys(MIGRATIONS)) {
    const bytes = await readFile(new URL("../../src/db/migrations/" + name, import.meta.url));
    assert.doesNotThrow(() => verifyMigrationSource(name, bytes));
    assert.throws(
      () => verifyMigrationSource(name, Buffer.concat([bytes, Buffer.from("\n")])),
      /migration_changed/,
    );
  }
});

test("permisos: auditoría append-only, identidad solo lectura, sin privilegios de recuperación", () => {
  assert.deepEqual(expectedRuntimePrivileges("admin_audit_events"), ["SELECT", "INSERT"]);
  for (const name of ["admin_identity", "admin_auth_user", "admin_auth_account"]) {
    assert.deepEqual(expectedRuntimePrivileges(name), ["SELECT"]);
  }
  assert.deepEqual(expectedRuntimePrivileges("admin_auth_verification"), []);
  for (const table of CATALOG_TABLES) {
    assert.equal(expectedRuntimePrivileges(table).includes("DELETE"), false);
  }
  assert.throws(() => expectedRuntimePrivileges("public.other"));
});

test("permisos: detecta permisos efectivos inesperados incluso concedidos por columna", () => {
  assert.doesNotThrow(() =>
    verifyRuntimePrivilege("admin_audit_events", "INSERT", {
      tableAllowed: true,
      columnAllowed: true,
    }),
  );
  assert.doesNotThrow(() =>
    verifyRuntimePrivilege("admin_audit_events", "UPDATE", {
      tableAllowed: false,
      columnAllowed: false,
    }),
  );
  for (const observed of [
    undefined,
    {},
    { tableAllowed: false, columnAllowed: true },
    { tableAllowed: true, columnAllowed: true },
  ]) {
    assert.throws(() => verifyRuntimePrivilege("admin_audit_events", "UPDATE", observed));
  }
  assert.throws(() =>
    verifyRuntimePrivilege("admin_auth_user", "SELECT", {
      tableAllowed: false,
      columnAllowed: true,
    }),
  );
});

test("limpieza: elimina solo UUID sintéticos indicados, en orden de dependencias", async () => {
  const calls = [],
    created = ledger();
  created.brands.push("10000000-0000-4000-8000-000000000001");
  created.product_variants.push("20000000-0000-4000-8000-000000000001");
  const client = {
    query: async (sql, values) => {
      calls.push({ sql, values });
      return { rowCount: values[0].length };
    },
  };
  assert.equal(await removeCreatedCatalogRows(client, created), 2);
  assert.deepEqual(
    calls.map((call) => call.sql),
    [
      "DELETE FROM zuma.product_variants WHERE id=ANY($1::uuid[])",
      "DELETE FROM zuma.brands WHERE id=ANY($1::uuid[])",
    ],
  );
  assert.deepEqual(calls[1].values, [created.brands]);
  await removeCreatedCatalogRows(client, ledger());
  assert.equal(calls.length, 2);
});

test("limpieza: un registro inválido o tabla de autenticación bloquea antes de enviar SQL", async () => {
  let queries = 0;
  const client = {
    query: () => {
      queries++;
      assert.fail();
    },
  };
  for (const created of [
    undefined,
    {},
    { ...ledger(), admin_identity: [] },
    { ...ledger(), brands: ["unsafe"] },
  ]) {
    await assert.rejects(removeCreatedCatalogRows(client, created), /cleanup_identifiers_invalid/);
  }
  assert.equal(queries, 0);
});

test("limpieza: los errores se propagan al coordinador para rollback", async () => {
  const created = ledger();
  created.brands.push("10000000-0000-4000-8000-000000000001");
  await assert.rejects(
    removeCreatedCatalogRows(
      {
        query: async () => {
          throw new Error("synthetic");
        },
      },
      created,
    ),
    /synthetic/,
  );
});

test("fixture: importación sin opt-in no lee configuración privada ni inicia conexiones", async () => {
  assert.equal(process.env.ZUMA_RUN_REMOTE_INTEGRATION, undefined);
  const fixture = await import("../integration/remote-fixture.mjs");
  assert.equal(typeof fixture.integrationSkip, "string");
  await assert.rejects(fixture.startPostgresFixture(), /development_connection_missing/);
  const code = await readFile(
    new URL("../integration/remote-fixture.mjs", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(code, /GRANT |CREATE ROLE |COMMENT ON SCHEMA|randomBytes|writeFile/);
});

test("migración: solo crea siete tablas zuma, duración acotada y permisos explícitos", async () => {
  const sql = await readFile(
    new URL("../../src/db/migrations/0002_administration_auth.sql", import.meta.url),
    "utf8",
  );
  const names = [...sql.matchAll(/CREATE TABLE ([\w.]+)/g)].map((m) => m[1]);
  assert.deepEqual(names.sort(), AUTH_TABLES.map((n) => "zuma." + n).sort());
  assert.match(sql, /expires_at <= created_at \+ interval '8 hours'/);
  assert.match(sql, /GRANT SELECT ON zuma\.admin_auth_user, zuma\.admin_auth_account TO zuma_app/);
  assert.doesNotMatch(sql, /GRANT[^;]*admin_auth_verification/);
  assert.doesNotMatch(sql, /GRANT[^;]*(?:ALL TABLES|CREATE|TRUNCATE)/);
});
