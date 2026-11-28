import assert from "node:assert/strict";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { parseEnv } from "node:util";
import { fileURLToPath } from "node:url";
import { mkdtemp, writeFile, unlink, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { TLSSocket } from "node:tls";
import pg from "pg";
import { betterAuth } from "better-auth";
import { hashPassword } from "better-auth/crypto";
import { readDevelopmentFile } from "../../src/lib/development-files.ts";
import { developmentPoolConfig } from "../../src/config/development-database.ts";
import { provisioningConnectionConfig } from "../../src/services/auth/provision-administrator.ts";
import { buildAdministrativeAuthOptions } from "../../src/lib/auth.ts";
import {
  DEVELOPMENT_SCHEMA_MARKER,
  DEVELOPMENT_PHOTO_SCHEMA_MARKER,
  DEVELOPMENT_CREATION_SCHEMA_MARKER,
  DEVELOPMENT_COMMERCE_SCHEMA_MARKER,
  DEVELOPMENT_CONTROLS_SCHEMA_MARKER,
  DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER,
} from "../../src/config/development-schema.ts";
import { readAdministratorBinding } from "../../src/repositories/administration.ts";
import { withClient } from "../../src/repositories/database.ts";
import { handleAdministrativeAuth } from "../../src/services/auth/http.ts";
import { installDestinationGuard } from "./destination-guard.mjs";
import { SecurityEvents } from "../../src/repositories/security-events.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
export const commerceIntegrationSkip =
  process.env.ZUMA_RUN_COMMERCE_INTEGRATION !== "emdbwbiybqbotwdtlula"
    ? "Requiere ejecución remota expresamente autorizada en desarrollo"
    : false;

async function privateConnectionOptions() {
  try {
    const values = parseEnv(await readDevelopmentFile(root, ".env.zuma-development.local", 16384)),
      runtime = parseEnv(await readDevelopmentFile(root, ".env.zuma-admin.local", 16384)),
      ca = await readDevelopmentFile(root, ".secrets/zuma-development-ca.crt", 65536);
    return {
      config: provisioningConnectionConfig({
        projectRef: "emdbwbiybqbotwdtlula",
        connectionUrl: values.ZUMA_DEV_ADMIN_URL,
        ca,
      }),
      runtimeConfig: developmentPoolConfig({
        environment: "development",
        projectRef: "emdbwbiybqbotwdtlula",
        connectionUrl: runtime.ZUMA_DEV_RUNTIME_URL,
        ca,
      }),
    };
  } catch {
    throw new Error("fixture_configuration_invalid");
  }
}

/** Namespace efímero: no crea cuentas/sesiones ni productos en el esquema real zuma. */
export async function commerceFixture({
  extended = false,
  onDatabaseError = () => {},
  beforeControls,
  beforeCommunications,
  afterCommunications,
  communications = false,
  sendResetPassword,
  onPasswordReset,
  origin = "http://127.0.0.1:39471",
  singleConnection = false,
} = {}) {
  const address = new URL(origin);
  assert.equal(address.origin, origin);
  assert.equal(address.protocol, "http:");
  assert.equal(address.hostname, "127.0.0.1");
  assert(Number(address.port) >= 1024);
  if (
    commerceIntegrationSkip ||
    process.env.VERCEL ||
    process.env.NODE_ENV === "production" ||
    (process.env.ZUMA_ENVIRONMENT !== undefined &&
      process.env.ZUMA_ENVIRONMENT !== "development") ||
    (process.env.NODE_TLS_REJECT_UNAUTHORIZED !== undefined &&
      process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "1")
  ) {
    throw new Error("development_not_authorized");
  }
  const namespace = "zuma_acceptance_" + randomUUID().replaceAll("-", "");
  assert(/^zuma_acceptance_[a-f0-9]{32}$/.test(namespace));
  const { config, runtimeConfig } = await privateConnectionOptions();
  const ledgerDirectory = await mkdtemp(path.join(tmpdir(), "zuma-commerce-acceptance-"));
  const ledgerFile = path.join(ledgerDirectory, "resources.json");
  const ledger = {
    projectRef: "emdbwbiybqbotwdtlula",
    namespace,
    objectKeys: [],
    objectIntegrity: {},
  };
  const saveLedger = () => writeFile(ledgerFile, JSON.stringify(ledger), { mode: 0o600 });
  await saveLedger();
  const admin = new pg.Client({
    ...config,
    application_name: "zuma_commerce_acceptance",
    options: "-c statement_timeout=15000 -c lock_timeout=3000",
  });
  admin.on("error", () => {});
  let pool,
    created = false;
  const map = (sql) => sql.replace(/\bzuma\./g, namespace + ".");
  async function identity(client, query, role, user) {
    const stream = client.connection?.stream,
      p = client.connectionParameters;
    assert(
      stream instanceof TLSSocket &&
        stream.authorized &&
        stream.encrypted &&
        stream.getProtocol() === "TLSv1.3",
    );
    assert.equal(p.host, config.host);
    assert.equal(p.user, user);
    assert.equal(p.database, "postgres");
    assert.equal(p.port, 5432);
    const r = (
      await query(
        "SELECT current_database() AS database,current_user AS role,obj_description('zuma'::regnamespace,'pg_namespace') AS marker,s.ssl,s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()",
      )
    ).rows[0];
    assert.equal(r.role, role);
    assert.equal(r.database, "postgres");
    assert.equal(r.ssl, true);
    assert.equal(r.version, "TLSv1.3");
    assert(
      [
        DEVELOPMENT_CREATION_SCHEMA_MARKER,
        DEVELOPMENT_COMMERCE_SCHEMA_MARKER,
        DEVELOPMENT_CONTROLS_SCHEMA_MARKER,
        DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER,
      ].includes(r.marker),
    );
  }
  const fingerprint = async () =>
    (
      await admin.query(
        "SELECT encode(sha256(convert_to(coalesce(string_agg(row_to_json(t)::text,E'\n' ORDER BY row_to_json(t)::text),''),'UTF8')),'hex') AS value FROM (SELECT 'products' AS kind,to_jsonb(p) AS row FROM zuma.products p UNION ALL SELECT 'variants',to_jsonb(v) FROM zuma.product_variants v UNION ALL SELECT 'photos',to_jsonb(p) FROM zuma.product_photos p UNION ALL SELECT 'identity',to_jsonb(i) FROM zuma.admin_identity i UNION ALL SELECT 'account',to_jsonb(a) FROM zuma.admin_auth_account a UNION ALL SELECT 'user',to_jsonb(u) FROM zuma.admin_auth_user u) t",
      )
    ).rows[0].value;
  async function close(retain = false) {
    try {
      if (pool) {
        await pool.end();
      }
      if (created && !retain) {
        await admin.query(`DROP SCHEMA ${namespace} CASCADE`);
        created = false;
      }
    } finally {
      await admin.end();
    }
  }
  try {
    await admin.connect();
    installDestinationGuard(admin, (query) => identity(admin, query, "postgres", config.user));
    const before = await fingerprint();
    const markers = [
      undefined,
      DEVELOPMENT_SCHEMA_MARKER,
      DEVELOPMENT_PHOTO_SCHEMA_MARKER,
      DEVELOPMENT_CREATION_SCHEMA_MARKER,
      DEVELOPMENT_COMMERCE_SCHEMA_MARKER,
      ...(extended ? [DEVELOPMENT_CONTROLS_SCHEMA_MARKER] : []),
      ...(communications ? [DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER] : []),
    ];
    const hashes = JSON.parse(
      communications
        ? DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER
        : extended
          ? DEVELOPMENT_CONTROLS_SCHEMA_MARKER
          : DEVELOPMENT_COMMERCE_SCHEMA_MARKER,
    ).migrations;
    await admin.query("BEGIN");
    try {
      for (const [index, [name, hash]] of Object.entries(hashes).entries()) {
        const source = await readDevelopmentFile(root, "src/db/migrations/" + name, 65536);
        assert.equal(createHash("sha256").update(source).digest("hex"), hash);
        if (name === "0006_commercial_controls.sql" && beforeControls) {
          await beforeControls((sql, values) => admin.query(map(sql), values));
        }
        if (name === "0007_communications.sql" && beforeCommunications) {
          await beforeCommunications((sql, values) => admin.query(map(sql), values));
        }
        const sql = map(source.replace(/^BEGIN;\r?\n/m, "").replace(/^COMMIT;\s*$/m, ""))
          .replace(/\bSCHEMA zuma\b/g, "SCHEMA " + namespace)
          .replace(/'zuma'/g, "'" + namespace + "'")
          .replace(/search_path=pg_catalog,zuma/g, "search_path=pg_catalog," + namespace);
        await admin.query(sql);
        if (name === "0007_communications.sql" && afterCommunications) {
          await afterCommunications((sql, values) => admin.query(map(sql), values));
        }
        if (index === 0) {
          created = true;
        }
        const marker = markers[index];
        if (marker) {
          const statement = (
            await admin.query(
              "SELECT format('COMMENT ON SCHEMA %I IS %L',$1::text,$2::text) AS sql",
              [namespace, marker],
            )
          ).rows[0].sql;
          await admin.query(statement);
        }
      }
      await admin.query(`GRANT USAGE ON SCHEMA ${namespace} TO zuma_app`);
      await admin.query(
        `GRANT SELECT,INSERT,UPDATE ON ${namespace}.brands,${namespace}.categories,${namespace}.products,${namespace}.product_variants TO zuma_app`,
      );
      await admin.query("COMMIT");
    } catch (error) {
      await admin.query("ROLLBACK");
      created = false;
      throw error;
    }
    pool = new pg.Pool({
      ...runtimeConfig,
      options: `-c search_path=${namespace}${singleConnection ? " -c statement_timeout=15000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=30000" : ""}`,
      max: singleConnection ? 1 : 5,
      ...(singleConnection ? { query_timeout: 20000 } : {}),
      application_name: "zuma_commerce_acceptance_runtime",
    });
    pool.on("error", () => {});
    pool.on("connect", (client) =>
      installDestinationGuard(client, (query) =>
        identity(client, query, "zuma_app", runtimeConfig.user),
      ),
    );
    const mappedPool = {
      connect: async () => {
        const client = await pool.connect();
        return {
          query: (sql, v) =>
            client.query(map(sql), v).catch((error) => {
              if (typeof error.code === "string" && /^[A-Z0-9]{5}$/.test(error.code)) {
                onDatabaseError(error.code);
              }
              throw error;
            }),
          release: (discard) => client.release(discard),
        };
      },
    };
    const id = "synthetic_" + randomUUID().replaceAll("-", "");
    const password = randomBytes(36).toString("base64url");
    const email = `acceptance-${randomUUID()}@example.invalid`;
    const encoded = await hashPassword(password);
    await admin.query(
      map(
        "INSERT INTO zuma.admin_auth_user(id,name,email,email_verified) VALUES($1,'Administrador sintético',$2,true)",
      ),
      [id, email],
    );
    await admin.query(
      map(
        "INSERT INTO zuma.admin_auth_account(id,account_id,provider_id,user_id,password) VALUES($1,$2,'credential',$2,$3)",
      ),
      [randomUUID(), id, encoded],
    );
    await admin.query(map("INSERT INTO zuma.admin_identity(user_id) VALUES($1)"), [id]);
    const signingKey = randomBytes(48).toString("base64url");
    const authentication = betterAuth(
      buildAdministrativeAuthOptions(
        { origin, signingKey },
        pool,
        true,
        communications && sendResetPassword ? { sendResetPassword, onPasswordReset } : undefined,
      ),
    );
    const access = (headers) => ({
      readSession: () =>
        authentication.api.getSession({ headers, query: { disableCookieCache: true } }),
      readBinding: (userId) => withClient(mappedPool, (c) => readAdministratorBinding(c, userId)),
    });
    const securityEvents = communications ? new SecurityEvents(mappedPool, signingKey) : null;
    const dependencies = {
      origin,
      handler: (r) => authentication.handler(r),
      access,
      recoveryEnabled: !!(communications && sendResetPassword),
      recordSecurity: securityEvents
        ? (kind, userId, email) => securityEvents.record(kind, userId, email)
        : undefined,
      revoke: (sessionId, userId, all) =>
        withClient(mappedPool, async (c) => {
          await c.query(
            all
              ? "DELETE FROM zuma.admin_auth_session WHERE user_id=$1"
              : "DELETE FROM zuma.admin_auth_session WHERE id=$1 AND user_id=$2",
            all ? [userId] : [sessionId, userId],
          );
        }),
      sessionExists: (sessionId, userId, all) =>
        withClient(
          mappedPool,
          async (c) =>
            (
              await c.query(
                all
                  ? "SELECT EXISTS(SELECT 1 FROM zuma.admin_auth_session WHERE user_id=$1) AS present"
                  : "SELECT EXISTS(SELECT 1 FROM zuma.admin_auth_session WHERE id=$1 AND user_id=$2) AS present",
                all ? [userId] : [sessionId, userId],
              )
            ).rows[0].present,
        ),
    };
    const request = (operation, body, headers) =>
      new Request(origin + "/api/auth/" + operation, {
        method: "POST",
        headers: {
          host: new URL(origin).host,
          origin,
          "content-type": "application/json",
          ...headers,
        },
        body: JSON.stringify(body),
      });
    const signIn = (password) =>
      handleAdministrativeAuth(
        request("sign-in/email", { email, password }),
        "sign-in/email",
        dependencies,
      );
    async function login() {
      const response = await signIn(password);
      assert.equal(response.status, 200, "synthetic_login_failed");
      const cookie = response.headers
        .getSetCookie()
        .map((c) => c.split(";")[0])
        .join("; ");
      assert(cookie);
      return new Headers({ cookie });
    }
    return {
      pool: mappedPool,
      adminQuery: (sql, v) => admin.query(map(sql), v),
      rawRuntime: pool,
      auth: authentication,
      origin,
      syntheticLogin: () => ({ email, password }),
      namespace,
      access,
      login,
      signIn,
      signInOriginal: () => signIn(password),
      requestReset: () =>
        handleAdministrativeAuth(
          request("request-password-reset", { email }),
          "request-password-reset",
          dependencies,
        ),
      securityEvents,
      dependencies,
      request,
      adminId: id,
      async registerObject(key, metadata) {
        assert(/^products\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.webp$/.test(key));
        ledger.objectKeys.push(key);
        ledger.objectIntegrity[key] = metadata;
        await saveLedger();
      },
      async objectRemoved(key) {
        ledger.objectKeys = ledger.objectKeys.filter((k) => k !== key);
        delete ledger.objectIntegrity[key];
        await saveLedger();
      },
      async verifyOriginal() {
        assert((await fingerprint()) === before, "original_catalog_or_identity_changed");
      },
      async close(retain = false) {
        let verified = false;
        try {
          verified = (await fingerprint()) === before;
        } finally {
          await close(retain);
        }
        assert(verified, "original_state_not_verified");
      },
      async verifyRemoved() {
        const check = new pg.Client({
          ...config,
          application_name: "zuma_acceptance_cleanup_check",
        });
        try {
          await check.connect();
          await identity(check, check.query.bind(check), "postgres", config.user);
          assert.equal(
            (await check.query("SELECT to_regnamespace($1) IS NULL AS removed", [namespace]))
              .rows[0].removed,
            true,
          );
          assert.equal(ledger.objectKeys.length, 0);
          await unlink(ledgerFile);
          await rmdir(ledgerDirectory);
        } finally {
          await check.end();
        }
      },
    };
  } catch (error) {
    await close().catch(() => {});
    if (!created && ledger.objectKeys.length === 0) {
      await unlink(ledgerFile).catch(() => {});
      await rmdir(ledgerDirectory).catch(() => {});
    }
    const controlled = new Error("synthetic_fixture_setup_failed");
    if (typeof error.code === "string" && /^[A-Z0-9]{5}$/.test(error.code)) {
      controlled.code = error.code;
    }
    throw controlled;
  }
}
