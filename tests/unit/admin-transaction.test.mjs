import test from "node:test";
import assert from "node:assert/strict";
import { withAdministrativeTransaction } from "../../src/services/administration/transaction.ts";
import { readAdministratorBinding } from "../../src/repositories/administration.ts";

const now = new Date("2026-11-25T12:00:00Z");
const change = () => ({
  entity: "variant",
  entityId: "30000000-0000-4000-8000-000000000001",
  operation: "update",
  changedFields: ["regularPriceCents", "acquisitionCostCents"],
});
const access = () => ({
  now: () => now,
  readSession: async () => ({
    session: {
      id: "synthetic-session",
      userId: "synthetic-administrator",
      createdAt: new Date(now.getTime() - 1000),
      expiresAt: new Date(now.getTime() + 60000),
    },
    user: { id: "synthetic-administrator" },
  }),
  readBinding: async () => ({ userId: "synthetic-administrator", enabled: true }),
});
function fixture(audit = "ok") {
  const calls = [],
    releases = [];
  let connections = 0;
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (text.startsWith("INSERT INTO zuma.admin_audit_events") && audit === "error") {
        throw new Error("placeholder");
      }
      return {
        command: text === "COMMIT" ? "COMMIT" : text.split(" ")[0],
        rowCount: audit === "empty" && text.startsWith("INSERT") ? 0 : 1,
        rows: [],
      };
    },
    release(value) {
      releases.push(value);
    },
  };
  return {
    calls,
    releases,
    client,
    get connections() {
      return connections;
    },
    pool: {
      async connect() {
        connections++;
        return client;
      },
    },
  };
}

test("auditoría: trabajo y registro utilizan el mismo cliente antes de un único COMMIT", async () => {
  const f = fixture();
  const result = await withAdministrativeTransaction(f.pool, access(), change(), async (client) => {
    assert.equal(client, f.client);
    await client.query("UPDATE zuma.product_variants SET regular_price_cents=$1 WHERE id=$2", [
      "12300",
      change().entityId,
    ]);
    return "done";
  });
  assert.equal(result, "done");
  assert.equal(f.connections, 1);
  const audit = f.calls.find((c) => c.text.startsWith("INSERT"));
  assert.equal(audit.values[1], "synthetic-administrator");
  assert.equal(audit.values[3], change().entityId);
  assert.deepEqual(audit.values[5], change().changedFields);
  assert.equal(f.calls.at(-1).text, "COMMIT");
  assert.equal(f.releases.length, 1);
  assert.equal(f.calls.filter((c) => c.text === "BEGIN").length, 1);
  assert.equal(f.calls.filter((c) => c.text === "COMMIT").length, 1);
});

test("auditoría: un usuario no autorizado no adquiere conexiones ni ejecuta trabajo", async () => {
  const f = fixture(),
    dependencies = access();
  dependencies.readSession = async () => null;
  await assert.rejects(
    withAdministrativeTransaction(f.pool, dependencies, change(), () => assert.fail()),
  );
  assert.equal(f.connections, 0);
});

test("auditoría: rechaza campos privados arbitrarios o actor enviado por el formulario", async () => {
  for (const invalid of [
    { ...change(), administratorId: "untrusted" },
    { ...change(), changedFields: ["password"] },
    { ...change(), values: { token: "placeholder" } },
    { ...change(), changedFields: ["name", "name"] },
  ]) {
    const f = fixture();
    await assert.rejects(
      withAdministrativeTransaction(f.pool, access(), invalid, () => assert.fail()),
    );
    assert.equal(f.connections, 0);
  }
});

test("auditoría: fallo o INSERT incompleto revierte sin confirmar el cambio", async () => {
  for (const mode of ["error", "empty"]) {
    const f = fixture(mode);
    await assert.rejects(
      withAdministrativeTransaction(f.pool, access(), change(), async (client) => {
        await client.query("UPDATE zuma.product_variants SET is_active=false WHERE id=$1", [
          change().entityId,
        ]);
      }),
      (e) => e.code === "storage_error",
    );
    assert.equal(f.calls.at(-1).text, "ROLLBACK");
    assert.equal(
      f.calls.some((c) => c.text === "COMMIT"),
      false,
    );
    assert.equal(f.releases.length, 1);
  }
});

test("auditoría: el fallo del trabajo no escribe un evento de éxito", async () => {
  const f = fixture();
  await assert.rejects(
    withAdministrativeTransaction(f.pool, access(), change(), async () => {
      throw new Error("placeholder");
    }),
  );
  assert.equal(
    f.calls.some((c) => c.text.startsWith("INSERT")),
    false,
  );
  assert.equal(f.calls.at(-1).text, "ROLLBACK");
});

test("auditoría: la identidad se consulta mediante SQL parametrizado y sin datos de cuenta", async () => {
  let call;
  const client = {
    async query(text, values) {
      call = { text, values };
      return { rows: [{ userId: "synthetic-administrator", enabled: true }] };
    },
  };
  const binding = await readAdministratorBinding(client, "synthetic-administrator");
  assert.deepEqual(call.values, ["synthetic-administrator"]);
  assert.ok(!call.text.includes("synthetic-administrator"));
  assert.ok(!/password|token|email/.test(call.text));
  assert.equal(binding.enabled, true);
});
