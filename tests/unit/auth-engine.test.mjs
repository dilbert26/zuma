import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import pg from "pg";
import { buildDevelopmentAuthOptions } from "../../src/lib/auth.ts";
import { developmentPoolConfig } from "../../src/config/development-database.ts";
import { administrativeSessionExpiry } from "../../src/services/auth/session-policy.ts";

function options() {
  const url = new URL("postgresql://db.emdbwbiybqbotwdtlula.supabase.co:5432/postgres");
  url.username = "zuma_app";
  url.password = "placeholder";
  const config = {
    environment: "development",
    projectRef: "emdbwbiybqbotwdtlula",
    connectionUrl: url.href,
    ca: ["-----BEGIN CERTIFICATE-----", "FIXTURE", "-----END CERTIFICATE-----", ""].join("\n"),
  };
  const pool = new pg.Pool(developmentPoolConfig(config));
  pool.connect = () => {
    throw new Error("Conexión prohibida en 3.2A");
  };
  const value = buildDevelopmentAuthOptions(
    {
      origin: "http://localhost:3000",
      signingKey: "abcdefghijklmnopqrstuvwxyz0123456789".repeat(2),
    },
    config,
    pool,
  );
  return { value, pool };
}

test("sesión: el hook real configurado limita a ocho horas sin prolongar expiraciones cortas", async () => {
  const { value, pool } = options();
  const createdAt = new Date("2026-11-25T12:00:00Z");
  try {
    for (const hours of [1, 8, 24]) {
      const session = { createdAt, expiresAt: new Date(createdAt.getTime() + hours * 3600000) };
      const result = await value.databaseHooks.session.create.before(session, null);
      assert.equal(
        result.data.expiresAt.getTime() - createdAt.getTime(),
        Math.min(hours, 8) * 3600000,
      );
      assert.equal(session.expiresAt.getTime() - createdAt.getTime(), hours * 3600000);
    }
  } finally {
    await pool.end();
  }
});

test("sesión: fechas ausentes, inválidas o invertidas bloquean", () => {
  for (const value of [
    null,
    {},
    { createdAt: new Date(), expiresAt: new Date(0) },
    { createdAt: new Date(NaN), expiresAt: new Date() },
  ]) {
    assert.throws(() => administrativeSessionExpiry(value));
  }
});

test("motor instalado: 1.7.28 y registro público/recuperación bloqueados sin crear usuarios", async () => {
  const metadata = JSON.parse(
    await readFile(new URL("../../node_modules/better-auth/package.json", import.meta.url), "utf8"),
  );
  assert.equal(metadata.version, "1.7.28");
  const { value, pool } = options();
  const database = Object.fromEntries(
    [
      "admin_auth_user",
      "admin_auth_account",
      "admin_auth_session",
      "admin_auth_verification",
      "admin_auth_rate_limit",
    ].map((name) => [name, []]),
  );
  // Motor real; persistencia exclusivamente simulada en memoria, nunca PostgreSQL.
  const auth = betterAuth({ ...value, database: memoryAdapter(database) });
  try {
    for (const route of [
      "sign-up/email",
      "request-password-reset",
      "reset-password",
      "update-user",
    ]) {
      const response = await auth.handler(
        new Request("http://localhost:3000/api/auth/" + route, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://localhost:3000" },
          body: "{}",
        }),
      );
      assert.equal(response.status, 404);
    }
    assert.equal(await auth.api.getSession({ headers: new Headers() }), null);
    for (const table of [
      "admin_auth_user",
      "admin_auth_account",
      "admin_auth_session",
      "admin_auth_verification",
    ]) {
      assert.deepEqual(database[table], []);
    }
  } finally {
    await pool.end();
  }
});

test("motor instalado: petición con cookie y origen ajeno bloqueada sin crear una sesión", async () => {
  const { value, pool } = options();
  const database = Object.fromEntries(
    [
      "admin_auth_user",
      "admin_auth_account",
      "admin_auth_session",
      "admin_auth_verification",
      "admin_auth_rate_limit",
    ].map((name) => [name, []]),
  );
  const auth = betterAuth({ ...value, database: memoryAdapter(database) });
  try {
    const response = await auth.handler(
      new Request("http://localhost:3000/api/auth/sign-out", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: "https://example.invalid",
          Cookie: "zuma-admin-development.session_token=placeholder",
        },
        body: "{}",
      }),
    );
    assert.equal(response.status, 403);
    assert.deepEqual(database.admin_auth_session, []);
  } finally {
    await pool.end();
  }
});
