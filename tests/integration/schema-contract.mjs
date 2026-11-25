import { createHash } from "node:crypto";
import { DevelopmentTargetError } from "./remote-target.mjs";

export const CATALOG_TABLES = Object.freeze([
  "brands",
  "categories",
  "product_variants",
  "products",
]);
export const AUTH_TABLES = Object.freeze([
  "admin_audit_events",
  "admin_auth_account",
  "admin_auth_rate_limit",
  "admin_auth_session",
  "admin_auth_user",
  "admin_auth_verification",
  "admin_identity",
]);
export const MIGRATIONS = Object.freeze({
  "0001_catalog.sql": "68e80acf4981335e2b9c062e8670c0afb5f2001a8958ef347895aaa7a8d32feb",
  "0002_administration_auth.sql":
    "dac45a51c8eeb37476468db8296623e728acc08f4f1b6b1db8515d13e274b2aa",
});

const legacyMarker = {
  purpose: "zuma-development",
  projectRef: "emdbwbiybqbotwdtlula",
  migrationSha256: MIGRATIONS["0001_catalog.sql"],
};
export const AUTH_SCHEMA_MARKER = JSON.stringify({
  purpose: legacyMarker.purpose,
  projectRef: legacyMarker.projectRef,
  contractVersion: 2,
  migrations: MIGRATIONS,
});

/** Reconoce contratos revisados; nunca escribe un marcador ni aplica migraciones. */
export function resolveSchemaContract(schema, actualTables) {
  const version =
    schema?.marker === JSON.stringify(legacyMarker)
      ? 1
      : schema?.marker === AUTH_SCHEMA_MARKER
        ? 2
        : null;
  const tables = version === 2 ? [...CATALOG_TABLES, ...AUTH_TABLES].sort() : [...CATALOG_TABLES];
  if (
    !version ||
    schema.owner !== "postgres" ||
    !Array.isArray(actualTables) ||
    actualTables.length !== tables.length ||
    [...actualTables].sort().join(",") !== tables.join(",")
  ) {
    throw new DevelopmentTargetError("schema_contract_unverified");
  }
  return { version, tables };
}

export function verifyMigrationSource(name, source) {
  if (
    !Object.hasOwn(MIGRATIONS, name) ||
    createHash("sha256").update(source).digest("hex") !== MIGRATIONS[name]
  ) {
    throw new DevelopmentTargetError("migration_changed");
  }
}

export function expectedRuntimePrivileges(table) {
  if (CATALOG_TABLES.includes(table)) {
    return ["SELECT", "INSERT", "UPDATE"];
  }
  if (["admin_auth_session", "admin_auth_rate_limit"].includes(table)) {
    return ["SELECT", "INSERT", "UPDATE", "DELETE"];
  }
  if (table === "admin_audit_events") {
    return ["SELECT", "INSERT"];
  }
  if (["admin_identity", "admin_auth_user", "admin_auth_account"].includes(table)) {
    return ["SELECT"];
  }
  if (table === "admin_auth_verification") {
    return [];
  }
  throw new DevelopmentTargetError("schema_table_unreviewed");
}

export function verifyRuntimePrivilege(table, privilege, observed) {
  const expected = expectedRuntimePrivileges(table).includes(privilege);
  if (
    observed?.tableAllowed !== expected ||
    typeof observed.columnAllowed !== "boolean" ||
    (!expected && observed.columnAllowed)
  ) {
    throw new DevelopmentTargetError("runtime_table_privileges_unexpected");
  }
}
