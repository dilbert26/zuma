import test from "node:test";
import assert from "node:assert/strict";
import {
  ADMINISTRATION_RUNTIME_FAILURE_CODES,
  AdministrationRuntimeDiagnosticError,
  administrationRuntimeFailureCode,
  atAdministrationRuntimeStage,
  logAdministrationRuntimeFailure,
  logProductionRuntimeUsernameClassification,
} from "../../src/lib/administration-runtime-diagnostics.ts";

test("runtime diagnosis replaces original errors with a fixed connection-stage code", async () => {
  const original = "synthetic-private-diagnostic-marker";
  await assert.rejects(
    atAdministrationRuntimeStage("postgres_connection_acquire", () => {
      throw new Error(original);
    }),
    (error) => {
      assert.ok(error instanceof AdministrationRuntimeDiagnosticError);
      assert.equal(error.code, "postgres_connection_acquire");
      assert.equal(error.message.includes(original), false);
      assert.equal(error.cause, undefined);
      return true;
    },
  );
});

test("runtime diagnosis distinguishes identity-query failures from connection failures", async () => {
  await assert.rejects(
    atAdministrationRuntimeStage("postgres_identity_query", () => {
      throw new Error("synthetic query failure");
    }),
    (error) => {
      assert.equal(error.code, "postgres_identity_query");
      return true;
    },
  );
});

test("runtime diagnosis preserves the innermost stage and rejects arbitrary codes", async () => {
  await assert.rejects(
    atAdministrationRuntimeStage("runtime_pool_initialization", () =>
      atAdministrationRuntimeStage("better_auth_package_check", () => {
        throw new Error("synthetic error");
      }),
    ),
    (error) => {
      assert.equal(error.code, "better_auth_package_check");
      return true;
    },
  );

  assert.deepEqual(
    administrationRuntimeFailureCode(new Error("synthetic error")),
    "runtime_initialization_unknown",
  );
  assert.equal(
    ADMINISTRATION_RUNTIME_FAILURE_CODES.includes("runtime_initialization_unknown"),
    true,
  );
});

test("runtime logger writes only its fixed event and diagnostic code", () => {
  const originalError = console.error;
  const calls = [];
  console.error = (...values) => calls.push(values);
  try {
    logAdministrationRuntimeFailure(new Error("synthetic-private-diagnostic-marker"));
  } finally {
    console.error = originalError;
  }

  assert.deepEqual(calls, [["zuma_admin_runtime_failure", "runtime_initialization_unknown"]]);
  assert.equal(JSON.stringify(calls).includes("synthetic-private-diagnostic-marker"), false);
});

test("runtime logger emits only the approved classification for a pooler-role mismatch", () => {
  const originalError = console.error;
  const calls = [];
  const diagnostic = { classification: "default_postgres" };
  console.error = (...values) => calls.push(values);
  try {
    logAdministrationRuntimeFailure(
      new AdministrationRuntimeDiagnosticError(
        "production_database_runtime_role_invalid",
        diagnostic,
      ),
    );
  } finally {
    console.error = originalError;
  }

  assert.deepEqual(calls, [
    ["zuma_admin_runtime_failure", "production_database_runtime_role_invalid", diagnostic],
  ]);
  assert.equal(JSON.stringify(calls).includes("zuma_app"), false);
  assert.equal(JSON.stringify(calls).includes("postgres."), false);
  assert.equal(JSON.stringify(calls).includes("synthetic-password"), false);
});

test("runtime username classification logger emits only the fixed category", () => {
  const originalInfo = console.info;
  const calls = [];
  console.info = (...values) => calls.push(values);
  try {
    logProductionRuntimeUsernameClassification("expected_zuma_app");
  } finally {
    console.info = originalInfo;
  }

  assert.deepEqual(calls, [["zuma_admin_runtime_username_class", "expected_zuma_app"]]);
});
