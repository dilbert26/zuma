import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import {
  loadProductionRuntimeConfiguration,
  productionAdministrationEnabled,
} from "../../src/config/production-runtime.ts";
import { buildAdministrativeAuthOptions } from "../../src/lib/auth.ts";
import { administrationEnabled } from "../../src/lib/administration-runtime.ts";
import { financialCommand } from "../../src/lib/admin-command.ts";
import pg from "pg";

function fixture() {
  const reference = "gdtytvohawxsvtqtigek";
  const url = new URL(`postgresql://db.${reference}.supabase.co:5432/postgres`);
  url.username = "zuma_app";
  url.password = randomBytes(24).toString("hex");
  return {
    NODE_ENV: "production",
    ZUMA_ENVIRONMENT: "production",
    ZUMA_ADMIN_ENABLED: "true",
    ZUMA_PRODUCTION_PROJECT_REF: reference,
    ZUMA_PRODUCTION_ORIGIN: "https://shop.example.test",
    ZUMA_PRODUCTION_RUNTIME_URL: url.href,
    ZUMA_PRODUCTION_AUTH_SECRET:
      randomBytes(48).toString("base64url") + "synthetic-fixture-0123456789abcdef",
    ZUMA_PRODUCTION_DATABASE_CA: [
      "-----BEGIN CERTIFICATE-----",
      "SYNTHETIC",
      "-----END CERTIFICATE-----",
    ].join("\n"),
  };
}
test("Producción: configuración explícita separada, runtime limitado y TLS obligatorio", () => {
  const input = fixture(),
    value = loadProductionRuntimeConfiguration(input);
  assert.equal(value.poolConfig.user, "zuma_app");
  assert.equal(value.poolConfig.ssl.rejectUnauthorized, true);
  assert.equal(JSON.parse(value.marker).purpose, "zuma-production");
  assert.equal(JSON.parse(value.marker).contractVersion, 7);
  assert.equal(value.poolConfig.connectionString, undefined);
  assert.equal(value.poolConfig.max, 1);
  assert.equal(value.poolConfig.query_timeout, 20000);
  assert.equal(value.poolConfig.connectionTimeoutMillis, 10000);
  assert.equal(
    value.poolConfig.options,
    "-c search_path=zuma -c statement_timeout=15000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=30000",
  );
});
test("Producción: ausencia de configuración no recurre a desarrollo o DATABASE_URL", () => {
  assert.equal(
    productionAdministrationEnabled({ NODE_ENV: "production", ZUMA_ADMIN_ENABLED: "true" }),
    false,
  );
  assert.equal(
    administrationEnabled({ NODE_ENV: "production", ZUMA_ADMIN_ENABLED: "true" }),
    false,
  );
  const input = fixture();
  delete input.ZUMA_PRODUCTION_RUNTIME_URL;
  input.ZUMA_DEV_RUNTIME_URL = "synthetic";
  input.DATABASE_URL = "synthetic";
  assert.throws(
    () => loadProductionRuntimeConfiguration(input),
    (error) => error.code === "production_runtime_url_syntax_invalid",
  );
});
test("Producción: el usuario exacto del Session Pooler se decodifica sin alteraciones", () => {
  const input = fixture();
  const url = new URL(input.ZUMA_PRODUCTION_RUNTIME_URL);
  url.hostname = "aws-1-us-east-1.pooler.supabase.com";
  url.username = `zuma_app.${input.ZUMA_PRODUCTION_PROJECT_REF}`;
  input.ZUMA_PRODUCTION_RUNTIME_URL = url.href;

  const configuration = loadProductionRuntimeConfiguration(input);
  assert.equal(configuration.poolConfig.user, `zuma_app.${input.ZUMA_PRODUCTION_PROJECT_REF}`);
  assert.equal(configuration.poolConfig.ssl.rejectUnauthorized, true);
  assert.equal(configuration.usernameClassification, "expected_zuma_app");
});
test("Producción: rechaza destino de desarrollo, rol administrativo, HTTP y parámetros TLS externos", () => {
  for (const [change, code] of [
    [
      { ZUMA_PRODUCTION_PROJECT_REF: "emdbwbiybqbotwdtlula" },
      "production_project_reference_invalid",
    ],
    [
      { ZUMA_PRODUCTION_PROJECT_REF: "abcdefghijklmnopqrst" },
      "production_project_reference_invalid",
    ],
    [{ ZUMA_PRODUCTION_ORIGIN: "http://shop.example.test" }, "production_origin_invalid"],
    [{ ZUMA_PRODUCTION_ORIGIN: "https://127.0.0.1" }, "production_origin_invalid"],
    [{ ZUMA_PRODUCTION_ORIGIN: "https://[::1]" }, "production_origin_invalid"],
    [{ NODE_TLS_REJECT_UNAUTHORIZED: "0" }, "production_tls_policy_invalid"],
    [{ ZUMA_PRODUCTION_ORIGIN: "https://shop.example.test/path" }, "production_origin_invalid"],
    [{ ZUMA_PRODUCTION_DATABASE_CA: "invalid" }, "production_database_ca_invalid"],
    [{ ZUMA_PRODUCTION_AUTH_SECRET: "invalid" }, "production_auth_secret_invalid"],
  ]) {
    assert.throws(
      () => loadProductionRuntimeConfiguration({ ...fixture(), ...change }),
      (error) => {
        assert.equal(error.code, code);
        return true;
      },
    );
  }
  for (const [mutate, code] of [
    [(u) => (u.username = "postgres"), "production_database_runtime_role_invalid"],
    [(u) => (u.search = "?sslmode=disable"), "production_connection_policy_invalid"],
    [(u) => (u.hostname = "other.example.test"), "production_database_host_invalid"],
    [(u) => (u.port = "6543"), "production_connection_policy_invalid"],
    [(u) => (u.password = ""), "production_database_password_invalid"],
  ]) {
    const input = fixture(),
      url = new URL(input.ZUMA_PRODUCTION_RUNTIME_URL);
    mutate(url);
    input.ZUMA_PRODUCTION_RUNTIME_URL = url.href;
    assert.throws(
      () => loadProductionRuntimeConfiguration(input),
      (error) => error.code === code,
    );
  }
});
test("Producción: registra solo metadatos seguros cuando el usuario del pooler no coincide", () => {
  const input = fixture();
  const url = new URL(input.ZUMA_PRODUCTION_RUNTIME_URL);
  url.hostname = "aws-1-us-east-1.pooler.supabase.com";
  url.username = `zuma_app.${input.ZUMA_PRODUCTION_PROJECT_REF}\u200b`;
  input.ZUMA_PRODUCTION_RUNTIME_URL = url.href;

  assert.throws(
    () => loadProductionRuntimeConfiguration(input),
    (error) => {
      assert.equal(error.code, "production_database_runtime_role_invalid");
      assert.deepEqual(error.usernameDiagnostic, { classification: "other" });
      assert.equal(JSON.stringify(error.usernameDiagnostic).includes("zuma_app"), false);
      assert.equal(JSON.stringify(error.usernameDiagnostic).includes("synthetic"), false);
      return true;
    },
  );
});
test("Producción: clasifica el usuario predeterminado del Session Pooler sin registrarlo", () => {
  const input = fixture();
  const url = new URL(input.ZUMA_PRODUCTION_RUNTIME_URL);
  url.hostname = "aws-1-us-east-1.pooler.supabase.com";
  url.username = `postgres.${input.ZUMA_PRODUCTION_PROJECT_REF}`;
  input.ZUMA_PRODUCTION_RUNTIME_URL = url.href;

  assert.throws(
    () => loadProductionRuntimeConfiguration(input),
    (error) => {
      assert.equal(error.code, "production_database_runtime_role_invalid");
      assert.deepEqual(error.usernameDiagnostic, { classification: "default_postgres" });
      assert.equal(JSON.stringify(error.usernameDiagnostic).includes("postgres."), false);
      return true;
    },
  );
});
test("Producción: Better Auth conserva registro bloqueado y cookies Secure revocables", async () => {
  const configuration = loadProductionRuntimeConfiguration(fixture()),
    pool = new pg.Pool(configuration.poolConfig);
  try {
    const options = buildAdministrativeAuthOptions(configuration.authentication, pool, false);
    assert.equal(options.emailAndPassword.disableSignUp, true);
    assert.equal(options.advanced.useSecureCookies, true);
    assert.equal(options.advanced.disableCSRFCheck, false);
    assert.equal(options.advanced.defaultCookieAttributes.httpOnly, true);
    assert.equal(options.session.cookieCache.enabled, false);
    assert.equal(options.session.expiresIn, 28800);
    assert.deepEqual(options.trustedOrigins, [configuration.authentication.origin]);
  } finally {
    await pool.end();
  }
});
test("Administración: reintento tras perder respuesta conserva identificador; datos diferentes recuperan la operación anterior", async () => {
  const originalFetch = globalThis.fetch,
    originalStorage = globalThis.sessionStorage,
    stored = new Map(),
    calls = [];
  globalThis.sessionStorage = {
    getItem: (k) => stored.get(k) ?? null,
    setItem: (k, v) => stored.set(k, v),
    removeItem: (k) => stored.delete(k),
  };
  const variantId = randomUUID(),
    input = { variantId, kind: "entry", quantity: 1, minimum: 0, reason: "Movimiento sintético" };
  let first = true;
  globalThis.fetch = async (url, options) => {
    const value = JSON.parse(options.body);
    calls.push({ url, value });
    if (first) {
      first = false;
      throw new Error("synthetic_network");
    }
    return Response.json(url.endsWith("operation-status") ? { applied: true } : { success: true });
  };
  try {
    await assert.rejects(financialCommand("inventory", variantId, input));
    const operationId = calls[0].value.operationId;
    assert.deepEqual(await financialCommand("inventory", variantId, { ...input, quantity: 2 }), {
      recovered: true,
    });
    assert.equal(calls[1].value.operationId, operationId);
    assert.equal(calls.length, 2);
    assert.equal(stored.size, 0);
    assert.equal(JSON.stringify([...stored]).includes("Movimiento"), false);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalStorage === undefined) {
      delete globalThis.sessionStorage;
    } else {
      globalThis.sessionStorage = originalStorage;
    }
  }
});
test("Administración: entradas inválidas no se guardan ni se envían", async () => {
  const prior = globalThis.sessionStorage;
  let writes = 0;
  globalThis.sessionStorage = {
    getItem: () => null,
    setItem: () => {
      writes++;
    },
  };
  try {
    await assert.rejects(financialCommand("inventory", randomUUID(), {}));
    assert.equal(writes, 0);
  } finally {
    if (prior === undefined) {
      delete globalThis.sessionStorage;
    } else {
      globalThis.sessionStorage = prior;
    }
  }
});
