import { readFile, lstat, open } from "node:fs/promises";
import { existsSync } from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import { parseEnv } from "node:util";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { installDestinationGuard } from "./destination-guard.mjs";
import {
  DevelopmentTargetError,
  validateDevelopmentConnection,
  verifyDevelopmentSession,
} from "./remote-target.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const configFile = path.join(root, ".env.zuma-development.local");
const passwordFile = path.join(root, ".env.zuma-development.runtime.local");
const targetFile = new URL("./development-target.json", import.meta.url);
const targetSource = await readFile(targetFile, "utf8");
const target = JSON.parse(targetSource);
const tables = ["product_variants", "products", "brands", "categories"];
const fail = (reason) => {
  throw new DevelopmentTargetError(reason);
};

async function localFile(file, maximum) {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > maximum) {
    fail("local_configuration_file_invalid");
  }
  return readFile(file, "utf8");
}

let configuration;
export const integrationSkip = !target.projectRef
  ? "Prueba pendiente: referencia de zuma-development no fijada por el propietario"
  : !existsSync(configFile)
    ? "Prueba pendiente: configuración local de zuma-development ausente"
    : !(configuration = parseEnv(await localFile(configFile, 16384))).ZUMA_DEV_ADMIN_URL
      ? "Prueba pendiente: conexión de zuma-development no configurada"
      : false;

/** Solo el proyecto remoto fijado; nunca utiliza DATABASE_URL ni inicia PostgreSQL local. */
export async function startPostgresFixture() {
  if (integrationSkip) {
    fail("development_connection_missing");
  }
  let admin,
    pool,
    cleaned = false,
    connectionFailed = false,
    phase = "configuration",
    destinationChecks = 0,
    removedRows = 0;
  async function close() {
    let failed = false;
    for (const connection of [pool, admin]) {
      if (connection) {
        try {
          await connection.end();
        } catch {
          failed = true;
        }
      }
    }
    pool = null;
    admin = null;
    if (failed) {
      fail("connection_cleanup_failed");
    }
  }
  try {
    const connection = validateDevelopmentConnection(target, configuration.ZUMA_DEV_ADMIN_URL);
    const caFile = path.resolve(root, configuration.ZUMA_DEV_CA_FILE ?? "");
    if (caFile !== path.join(root, ".secrets", "zuma-development-ca.crt")) {
      fail("development_ca_path_invalid");
    }
    if ((await lstat(path.join(root, ".secrets"))).isSymbolicLink()) {
      fail("development_ca_path_invalid");
    }
    const ca = await localFile(caFile, 65536);
    const options = {
      host: connection.host,
      port: connection.port,
      database: connection.database,
      user: connection.user,
      password: connection.password,
      ssl: { ca, rejectUnauthorized: true },
      connectionTimeoutMillis: 10000,
      query_timeout: 20000,
      application_name: "zuma_development_integration",
      options:
        "-c statement_timeout=15000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=30000",
    };
    function guard(client, expectedRole, expectedUser) {
      installDestinationGuard(client, async (query) => {
        const parameters = client.connectionParameters;
        if (
          (await readFile(targetFile, "utf8")) !== targetSource ||
          target.projectRef !== "emdbwbiybqbotwdtlula" ||
          parameters.host !== connection.host ||
          parameters.port !== 5432 ||
          parameters.user !== expectedUser ||
          parameters.database !== "postgres" ||
          client.connection.stream.encrypted !== true ||
          client.connection.stream.authorized !== true
        ) {
          fail("destination_changed_or_unverified");
        }
        const result = await query("SELECT current_database() AS database,current_user AS role");
        if (result.rows[0]?.database !== "postgres" || result.rows[0]?.role !== expectedRole) {
          fail("destination_session_mismatch");
        }
        destinationChecks++;
      });
    }
    admin = new pg.Client(options);
    admin.on("error", () => {
      connectionFailed = true;
    });
    phase = "connect";
    await admin.connect();
    guard(admin, "postgres", connection.user);
    phase = "preflight";
    await admin.query("BEGIN READ ONLY");
    const identity = (
      await admin.query(`SELECT current_database() AS database,current_user AS role,
      current_setting('transaction_read_only') AS "readOnly"`)
    ).rows[0];
    verifyDevelopmentSession(identity, admin.connection.stream);
    const schema = (
      await admin.query(
        `SELECT obj_description(oid,'pg_namespace') AS marker,pg_get_userbyid(nspowner) AS owner
      FROM pg_namespace WHERE nspname=$1`,
        ["zuma"],
      )
    ).rows[0];
    const role = (await admin.query("SELECT 1 FROM pg_roles WHERE rolname=$1", ["zuma_app"]))
      .rows[0];
    const migration = await readFile(
      new URL("../../src/db/migrations/0001_catalog.sql", import.meta.url),
      "utf8",
    );
    if (createHash("sha256").update(migration).digest("hex") !== target.migrationSha256) {
      fail("migration_changed");
    }
    const marker = JSON.stringify({
      purpose: "zuma-development",
      projectRef: target.projectRef,
      migrationSha256: target.migrationSha256,
    });
    if (schema && (schema.marker !== marker || schema.owner !== "postgres")) {
      fail("existing_schema_not_owned");
    }
    if (!schema && role) {
      fail("existing_runtime_role_not_owned");
    }
    await admin.query("ROLLBACK");
    if (
      !(await admin.query("SELECT pg_try_advisory_lock(1886745715,2) AS acquired")).rows[0].acquired
    ) {
      fail("development_tests_already_running");
    }
    // Revisión posterior al bloqueo; otro ejecutor no debe cambiar la preparación observada.
    const actualSchema = (
      await admin.query(
        "SELECT obj_description(oid,'pg_namespace') AS marker FROM pg_namespace WHERE nspname=$1",
        ["zuma"],
      )
    ).rows[0];
    if (!!actualSchema !== !!schema || actualSchema?.marker !== schema?.marker) {
      fail("schema_changed_during_preflight");
    }
    if (!schema) {
      phase = "migration";
      // Este archivo fijado por hash solo tiene comentarios de línea completos;
      // no contiene semicolones dentro de literales ni funciones.
      // Cada sentencia se envía por separado para verificar el destino antes de cada escritura.
      for (const statement of migration
        .replace(/^\s*--.*$/gm, "")
        .split(";")
        .map((part) => part.trim())
        .filter(Boolean)) {
        await admin.query(statement);
      }
      await admin.query(`COMMENT ON SCHEMA zuma IS ${pg.escapeLiteral(marker)}`);
    }
    const actualTables = (
      await admin.query("SELECT tablename FROM pg_tables WHERE schemaname=$1 ORDER BY tablename", [
        "zuma",
      ])
    ).rows.map((r) => r.tablename);
    if (actualTables.join(",") !== [...tables].sort().join(",")) {
      fail("schema_tables_unexpected");
    }
    const unexpectedObjects = (
      await admin.query(`SELECT
      EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname='zuma' AND c.relkind NOT IN ('r','i'))
      OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='zuma')
      OR EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
        JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='zuma' AND NOT t.tgisinternal)
      AS unexpected`)
    ).rows[0];
    if (unexpectedObjects.unexpected) {
      fail("schema_objects_unexpected");
    }
    for (const table of tables) {
      if (
        (await admin.query(`SELECT EXISTS(SELECT 1 FROM zuma.${table}) AS occupied`)).rows[0]
          .occupied
      ) {
        fail("development_schema_contains_data");
      }
    }
    let runtimePassword = configuration.ZUMA_DEV_RUNTIME_PASSWORD;
    phase = "runtime_configuration";
    if (existsSync(passwordFile)) {
      const saved = parseEnv(await localFile(passwordFile, 16384)).ZUMA_DEV_RUNTIME_PASSWORD;
      if (runtimePassword && runtimePassword !== saved) {
        fail("runtime_password_configuration_conflict");
      }
      // La comprobación anterior exige coincidencia; solo completar el valor ausente.
      runtimePassword ||= saved;
    }
    if (!role && !runtimePassword) {
      runtimePassword = randomBytes(32).toString("hex");
      const handle = await open(passwordFile, "wx", 0o600);
      try {
        await handle.writeFile(`ZUMA_DEV_RUNTIME_PASSWORD="${runtimePassword}"\n`);
      } finally {
        await handle.close();
      }
    }
    if (
      typeof runtimePassword !== "string" ||
      runtimePassword.length < 24 ||
      runtimePassword.length > 256 ||
      /[\x00-\x1f\x7f]/.test(runtimePassword)
    ) {
      fail("runtime_password_missing_or_invalid");
    }
    if (!role) {
      await admin.query(
        `CREATE ROLE zuma_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT PASSWORD ${pg.escapeLiteral(runtimePassword)}`,
      );
    }
    const permissions = (
      await admin.query(
        `SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,rolinherit,rolcanlogin,
      (SELECT count(*)::integer FROM pg_auth_members WHERE member=r.oid) AS memberships,
      has_schema_privilege(r.oid,'public','CREATE') AS public_create
      FROM pg_roles r WHERE rolname=$1`,
        ["zuma_app"],
      )
    ).rows[0];
    if (
      !permissions?.rolcanlogin ||
      permissions.rolsuper ||
      permissions.rolcreatedb ||
      permissions.rolcreaterole ||
      permissions.rolreplication ||
      permissions.rolbypassrls ||
      permissions.rolinherit ||
      permissions.memberships !== 0 ||
      permissions.public_create
    ) {
      fail("runtime_privileges_unsafe");
    }
    await admin.query("GRANT USAGE ON SCHEMA zuma TO zuma_app");
    await admin.query("GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA zuma TO zuma_app");
    pool = new pg.Pool({
      ...options,
      user: connection.runtimeUser,
      password: () => runtimePassword,
      max: 3,
      idleTimeoutMillis: 1000,
    });
    pool.on("error", () => {
      connectionFailed = true;
    });
    pool.on("connect", (client) => guard(client, "zuma_app", connection.runtimeUser));
    const runtime = await pool.query(
      "SELECT current_user AS role,has_schema_privilege('zuma','CREATE') AS ddl,has_table_privilege('zuma.brands','DELETE') AS delete",
    );
    if (runtime.rows[0].role !== "zuma_app" || runtime.rows[0].ddl || runtime.rows[0].delete) {
      fail("runtime_identity_or_privileges_invalid");
    }
    const outside = (
      await pool.query(`SELECT
      has_database_privilege(current_database(),'CREATE')
      OR EXISTS(SELECT 1 FROM pg_namespace n WHERE n.nspname !~ '^pg_'
        AND n.nspname NOT IN ('information_schema','zuma') AND has_schema_privilege(n.oid,'CREATE'))
      OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE p.prosecdef AND n.nspname !~ '^pg_' AND n.nspname NOT IN ('information_schema','zuma')
        AND has_schema_privilege(n.oid,'USAGE') AND has_function_privilege(p.oid,'EXECUTE'))
      OR EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE c.relkind IN ('r','p','v','m','f') AND n.nspname !~ '^pg_'
        AND n.nspname NOT IN ('information_schema','zuma') AND has_schema_privilege(n.oid,'USAGE')
        AND has_table_privilege(c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE')) AS unsafe`)
    ).rows[0];
    if (outside.unsafe) {
      fail("runtime_cross_schema_privileges_unsafe");
    }
    return {
      admin,
      pool,
      migration,
      get cleaned() {
        return cleaned;
      },
      get audit() {
        return {
          projectRef: target.projectRef,
          migrationSha256: target.migrationSha256,
          schemaCreated: !schema,
          runtimeRoleCreated: !role,
          destinationChecks,
          syntheticRowsRemoved: removedRows,
          cleaned,
        };
      },
      async cleanup(created) {
        let failed = false;
        try {
          if (connectionFailed) {
            fail("runtime_pool_error");
          }
          await admin.query("BEGIN");
          for (const table of tables) {
            const ids = created?.[table];
            if (!Array.isArray(ids) || ids.some((id) => !/^[a-f0-9-]{36}$/.test(id))) {
              fail("cleanup_identifiers_invalid");
            }
            if (ids.length) {
              const removed = await admin.query(
                `DELETE FROM zuma.${table} WHERE id=ANY($1::uuid[])`,
                [ids],
              );
              removedRows += removed.rowCount;
            }
          }
          for (const table of tables) {
            if (
              (await admin.query(`SELECT EXISTS(SELECT 1 FROM zuma.${table}) AS occupied`)).rows[0]
                .occupied
            ) {
              fail("cleanup_unknown_data_preserved");
            }
          }
          await admin.query("COMMIT");
          cleaned = true;
        } catch {
          failed = true;
          await admin.query("ROLLBACK").catch(() => {});
        } finally {
          await close();
        }
        if (failed) {
          fail("synthetic_data_cleanup_failed");
        }
      },
    };
  } catch (error) {
    await close();
    if (error instanceof DevelopmentTargetError) {
      throw error;
    }
    const code =
      typeof error?.code === "string" && /^[A-Z0-9_]{2,40}$/.test(error.code)
        ? `_${error.code}`
        : "";
    throw new DevelopmentTargetError(`${phase}_failed${code}`);
  }
}
