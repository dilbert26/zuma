import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import pg from "pg";
import { getAuthTables } from "better-auth/db";
import {
  DEVELOPMENT_PROJECT_REF,
  DevelopmentConfigurationError,
  developmentPoolConfig,
  assertDevelopmentRuntimeIdentity,
} from "../../src/config/development-database.ts";
import { buildDevelopmentAuthOptions } from "../../src/lib/auth.ts";
import { administratorLoginSchema } from "../../src/schemas/auth.ts";

// Marcadores públicos en memoria: no son un certificado válido ni credenciales operativas.
const ca = ["-----BEGIN CERTIFICATE-----", "FIXTURE", "-----END CERTIFICATE-----", ""].join("\n");
function input() {
  const url = Object.assign(
    new URL(`postgresql://db.${DEVELOPMENT_PROJECT_REF}.supabase.co:5432/postgres`),
    {
      username: "zuma_app",
      password: "placeholder",
    },
  );
  return {
    environment: "development",
    projectRef: DEVELOPMENT_PROJECT_REF,
    connectionUrl: url.href,
    ca,
  };
}
const authentication = () => ({
  origin: "http://localhost:3000",
  signingKey: "abcdefghijklmnopqrstuvwxyz0123456789".repeat(2),
});
const blocked = (work) => assert.throws(work, DevelopmentConfigurationError);
const identity = () => ({
  database: "postgres",
  role: "zuma_app",
  schema: "zuma",
  superuser: false,
  createDatabase: false,
  createRole: false,
  bypassRls: false,
});

test("auth: el destino coincide con el proyecto de desarrollo ya fijado", async () => {
  const target = JSON.parse(
    await readFile(new URL("../integration/development-target.json", import.meta.url), "utf8"),
  );
  assert.equal(DEVELOPMENT_PROJECT_REF, target.projectRef);
});

test("auth: prepara pg runtime con TLS y esquema sin abrir conexiones", () => {
  const options = developmentPoolConfig(input());
  assert.equal(options.user, "zuma_app");
  assert.equal(options.database, "postgres");
  assert.equal(options.ssl.ca, ca);
  assert.equal(options.ssl.rejectUnauthorized, true);
  assert.equal(options.options, "-c search_path=zuma");
  assert.equal(options.connectionString, undefined);
  assert.equal(options.max, 5);
});

test("auth: admite pooler de sesión con rol runtime y referencia exacta", () => {
  const config = input(),
    url = new URL(config.connectionUrl);
  url.hostname = "aws-0-example.pooler.supabase.com";
  url.username = `zuma_app.${DEVELOPMENT_PROJECT_REF}`;
  config.connectionUrl = url.href;
  assert.equal(developmentPoolConfig(config).user, url.username);
});

test("auth: bloquea entorno original, roles administrativos, SSL externo y pooler transaccional", () => {
  for (const mutate of [
    (c) => {
      c.environment = "production";
    },
    (c) => {
      c.projectRef = "abcdefghijklmnopqrst";
    },
    (c) => {
      c.adminUrl = "placeholder";
    },
    (c) => {
      const u = new URL(c.connectionUrl);
      u.username = "postgres";
      c.connectionUrl = u.href;
    },
    (c) => {
      const u = new URL(c.connectionUrl);
      u.hostname = "db.abcdefghijklmnopqrst.supabase.co";
      c.connectionUrl = u.href;
    },
    (c) => {
      const u = new URL(c.connectionUrl);
      u.port = "6543";
      c.connectionUrl = u.href;
    },
    (c) => {
      const u = new URL(c.connectionUrl);
      u.search = "sslmode=disable";
      c.connectionUrl = u.href;
    },
    (c) => {
      const u = new URL(c.connectionUrl);
      u.hash = "untrusted";
      c.connectionUrl = u.href;
    },
    (c) => {
      c.ca = "placeholder";
    },
  ]) {
    const config = input();
    mutate(config);
    blocked(() => developmentPoolConfig(config));
  }
});

test("auth: rechaza configuración ausente sin fallback a variables globales", () => {
  for (const config of [undefined, {}, { DATABASE_URL: "placeholder" }]) {
    blocked(() => developmentPoolConfig(config));
  }
});

test("auth: diagnóstico controlado no adjunta entradas privadas", () => {
  const config = input();
  config.projectRef = "untrusted";
  assert.throws(
    () => developmentPoolConfig(config),
    (error) => {
      assert.equal(error.message.includes(config.connectionUrl), false);
      assert.equal(error.message.includes(ca), false);
      assert.equal(Object.hasOwn(error, "cause"), false);
      return error instanceof DevelopmentConfigurationError;
    },
  );
});

test("auth: exige identidad runtime y canal TLS autorizado", () => {
  assert.doesNotThrow(() =>
    assertDevelopmentRuntimeIdentity(identity(), { encrypted: true, authorized: true }),
  );
  for (const role of [undefined, "postgres", "otro"]) {
    blocked(() =>
      assertDevelopmentRuntimeIdentity(
        { ...identity(), role },
        { encrypted: true, authorized: true },
      ),
    );
  }
  for (const tls of [undefined, {}, { encrypted: true, authorized: false }]) {
    blocked(() => assertDevelopmentRuntimeIdentity(identity(), tls));
  }
  blocked(() =>
    assertDevelopmentRuntimeIdentity(
      { ...identity(), superuser: true },
      { encrypted: true, authorized: true },
    ),
  );
});

test("auth: login normaliza solo correo y conserva la contraseña íntegra", () => {
  const password = " placeholder ".repeat(2);
  const result = administratorLoginSchema.parse({
    email: " ADMIN@EXAMPLE.INVALID ",
    password,
  });
  assert.equal(result.email, "admin@example.invalid");
  assert.equal(result.password, password);
  assert.equal(
    administratorLoginSchema.safeParse({ email: result.email, password: "" }).success,
    false,
  );
  assert.equal(administratorLoginSchema.safeParse({ ...result, role: "admin" }).success, false);
});

test("auth: opciones reales de Better Auth sin instancia, consultas ni registro público", async () => {
  const config = input(),
    pool = new pg.Pool(developmentPoolConfig(config));
  let connects = 0;
  pool.connect = () => {
    connects++;
    throw new Error("Conexión prohibida en 3.1");
  };
  try {
    const options = buildDevelopmentAuthOptions(authentication(), config, pool);
    assert.equal(options.database, pool);
    assert.equal(options.emailAndPassword.disableSignUp, true);
    assert.equal(options.emailAndPassword.revokeSessionsOnPasswordReset, true);
    assert.equal(options.session.expiresIn, 28800);
    assert.equal(options.session.disableSessionRefresh, true);
    assert.equal(options.session.cookieCache.enabled, false);
    assert.equal(options.advanced.disableCSRFCheck, false);
    assert.equal(options.advanced.disableOriginCheck, false);
    assert.equal(options.advanced.defaultCookieAttributes.httpOnly, true);
    assert.equal(options.advanced.defaultCookieAttributes.sameSite, "lax");
    assert.equal(options.advanced.defaultCookieAttributes.domain, undefined);
    assert.equal(options.rateLimit.storage, "database");
    assert.equal(options.rateLimit.enabled, true);
    assert.equal(options.telemetry.enabled, false);
    assert.ok(options.disabledPaths.includes("/request-password-reset"));
    const tables = getAuthTables(options);
    assert.equal(Object.keys(tables).length, 5);
    assert.equal(tables.session.fields.token.unique, true);
    assert.equal(tables.account.fields.password.returned, false);
    assert.equal(connects, 0);
    assert.equal(pool.totalCount, 0);
  } finally {
    await pool.end();
  }
});

test("auth: no permite un pool ajeno ni TLS personalizado que omita comprobaciones", async () => {
  const config = input(),
    options = developmentPoolConfig(config);
  for (const patch of [
    { user: "postgres" },
    { host: "example.invalid" },
    { options: "-c search_path=public" },
    { ssl: { ca, rejectUnauthorized: false } },
    { ssl: { ca, rejectUnauthorized: true, checkServerIdentity: () => undefined } },
  ]) {
    const pool = new pg.Pool({ ...options, ...patch });
    try {
      blocked(() => buildDevelopmentAuthOptions(authentication(), config, pool));
    } finally {
      await pool.end();
    }
  }
});

test("auth: bloquea origen remoto, comodines y clave incompleta", async () => {
  const config = input(),
    pool = new pg.Pool(developmentPoolConfig(config));
  try {
    for (const origin of [
      "https://zumas.vercel.app",
      "https://example.invalid",
      "http://localhost:3000/otro",
      "http://localhost:3000?x=1",
    ]) {
      blocked(() => buildDevelopmentAuthOptions({ ...authentication(), origin }, config, pool));
    }
    blocked(() =>
      buildDevelopmentAuthOptions({ ...authentication(), signingKey: "placeholder" }, config, pool),
    );
    const options = buildDevelopmentAuthOptions(
      { ...authentication(), origin: "https://localhost:3000" },
      config,
      pool,
    );
    assert.equal(options.advanced.useSecureCookies, true);
  } finally {
    await pool.end();
  }
});

test("auth: SQL revisable contiene todas las columnas del esquema de la biblioteca instalada", async () => {
  const config = input(),
    pool = new pg.Pool(developmentPoolConfig(config));
  try {
    const sql = await readFile(
      new URL("../../src/db/migrations/0002_administration_auth.sql", import.meta.url),
      "utf8",
    );
    const tables = getAuthTables(buildDevelopmentAuthOptions(authentication(), config, pool));
    for (const table of Object.values(tables)) {
      const body = new RegExp(
        "CREATE TABLE zuma\\." + table.modelName + " \\(([\\s\\S]*?)\\n\\);",
        "u",
      ).exec(sql)?.[1];
      assert.ok(body);
      for (const [name, field] of Object.entries(table.fields)) {
        const column = field.fieldName ?? name;
        const type =
          field.type === "string"
            ? "text"
            : field.type === "boolean"
              ? "boolean"
              : field.type === "date"
                ? "timestamptz"
                : field.bigint
                  ? "bigint"
                  : "integer";
        assert.match(body, new RegExp("\\b" + column + " " + type + "\\b"));
        if (field.required) {
          assert.match(body, new RegExp("\\b" + column + " " + type + " NOT NULL"));
        }
      }
    }
    assert.match(sql, /singleton boolean PRIMARY KEY DEFAULT true CHECK \(singleton\)/);
    assert.match(sql, /GRANT SELECT ON zuma\.admin_identity TO zuma_app/);
    assert.match(sql, /GRANT SELECT, INSERT ON zuma\.admin_audit_events TO zuma_app/);
    assert.doesNotMatch(
      sql.replace(/--[^\n]*/g, ""),
      /\b(?:INSERT INTO|DROP|TRUNCATE|ALTER ROLE|CREATE ROLE)\b/i,
    );
  } finally {
    await pool.end();
  }
});
