import test from "node:test";
import assert from "node:assert/strict";
import { loadDevelopmentRuntimeConfiguration } from "../../src/config/development-runtime.ts";
import { DevelopmentConfigurationError } from "../../src/config/development-database.ts";

const ca = ["-----BEGIN CERTIFICATE-----", "FIXTURE", "-----END CERTIFICATE-----", ""].join("\n");
function environment() {
  const url = new URL("postgresql://db.emdbwbiybqbotwdtlula.supabase.co:5432/postgres");
  url.username = "zuma_app";
  url.password = "placeholder";
  return {
    NODE_ENV: "development",
    ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
    ZUMA_DEV_RUNTIME_URL: url.href,
    ZUMA_DEV_AUTH_ORIGIN: "http://localhost:3000",
    ZUMA_DEV_AUTH_SECRET: "abcdefghijklmnopqrstuvwxyz0123456789".repeat(2),
  };
}

test("runtime: configura solo el rol limitado y proyecto autorizado, sin conexiones", () => {
  const result = loadDevelopmentRuntimeConfiguration(environment(), ca);
  assert.equal(result.poolConfig.user, "zuma_app");
  assert.equal(result.poolConfig.host, "db.emdbwbiybqbotwdtlula.supabase.co");
  assert.equal(result.poolConfig.ssl.rejectUnauthorized, true);
  assert.equal(result.poolConfig.options, "-c search_path=zuma");
  assert.equal(result.authentication.origin, "http://localhost:3000");
});

test("runtime: ninguna variable original o administrativa completa variables ausentes", () => {
  for (const field of Object.keys(environment())) {
    const input = environment();
    delete input[field];
    Object.assign(input, {
      DATABASE_URL: "placeholder",
      BETTER_AUTH_SECRET: "placeholder",
      ZUMA_DEV_ADMIN_URL: "placeholder",
      NEXT_PUBLIC_DATABASE_URL: "placeholder",
    });
    assert.throws(
      () => loadDevelopmentRuntimeConfiguration(input, ca),
      DevelopmentConfigurationError,
    );
  }
});

test("runtime: bloquea producción, Vercel, otro proyecto y usuario administrativo", () => {
  for (const patch of [
    { NODE_ENV: "production" },
    { VERCEL: "1" },
    { VERCEL: "0" },
    { ZUMA_DEV_PROJECT_REF: "abcdefghijklmnopqrst" },
    { ZUMA_DEV_RUNTIME_URL: environment().ZUMA_DEV_RUNTIME_URL.replace("zuma_app", "postgres") },
    {
      ZUMA_DEV_RUNTIME_URL: environment().ZUMA_DEV_RUNTIME_URL.replace(
        "emdbwbiybqbotwdtlula",
        "abcdefghijklmnopqrst",
      ),
    },
    { ZUMA_DEV_RUNTIME_URL: environment().ZUMA_DEV_RUNTIME_URL + "?sslmode=disable" },
    { ZUMA_DEV_AUTH_ORIGIN: "https://zumas.vercel.app" },
  ]) {
    assert.throws(
      () => loadDevelopmentRuntimeConfiguration({ ...environment(), ...patch }, ca),
      DevelopmentConfigurationError,
    );
  }
});

test("runtime: conserva entradas y no adjunta secretos al diagnóstico", () => {
  const input = environment(),
    before = { ...input };
  loadDevelopmentRuntimeConfiguration(input, ca);
  assert.deepEqual(input, before);
  input.ZUMA_DEV_AUTH_ORIGIN = "invalid";
  assert.throws(
    () => loadDevelopmentRuntimeConfiguration(input, ca),
    (error) => {
      assert.equal(error.message.includes(input.ZUMA_DEV_RUNTIME_URL), false);
      assert.equal(error.message.includes(input.ZUMA_DEV_AUTH_SECRET), false);
      assert.equal(error.cause, undefined);
      return error instanceof DevelopmentConfigurationError;
    },
  );
});
