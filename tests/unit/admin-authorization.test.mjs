import test from "node:test";
import assert from "node:assert/strict";
import {
  requireAdministrator,
  requireFreshAdministrator,
  AdministrationAccessError,
} from "../../src/services/auth/authorization.ts";

const now = new Date("2026-11-25T12:00:00.000Z");
const record = () => ({
  session: {
    id: "synthetic-session",
    userId: "synthetic-administrator",
    createdAt: new Date(now.getTime() - 60000),
    expiresAt: new Date(now.getTime() + 3600000),
    token: "placeholder",
  },
  user: { id: "synthetic-administrator", password: "placeholder" },
});
function access(...values) {
  const session = values.length ? values[0] : record();
  const binding =
    values.length > 1 ? values[1] : { userId: "synthetic-administrator", enabled: true };
  return { readSession: async () => session, readBinding: async () => binding, now: () => now };
}
const code = (expected) => (error) =>
  error instanceof AdministrationAccessError && error.code === expected;

test("administración: solo retorna identidad mínima de una sesión y vínculo verificados", async () => {
  const principal = await requireAdministrator(access());
  assert.deepEqual(Object.keys(principal).sort(), [
    "administratorId",
    "authenticatedAt",
    "sessionId",
  ]);
  assert.equal(Object.isFrozen(principal), true);
  assert.equal(JSON.stringify(principal).includes("placeholder"), false);
});

test("administración: una cookie ausente, revocada o respuesta malformada no autoriza", async () => {
  for (const value of [
    null,
    undefined,
    {},
    { role: "admin" },
    { ...record(), session: { ...record().session, createdAt: "2026-11-25" } },
  ]) {
    await assert.rejects(requireAdministrator(access(value)), code("authentication_required"));
  }
});

test("administración: sesión ajena, caducada o futura bloquea antes de leer permisos", async () => {
  for (const patch of [
    { userId: "another-user" },
    { expiresAt: new Date(now) },
    { createdAt: new Date(now.getTime() + 1000) },
    { createdAt: new Date(now.getTime() - 28800000), expiresAt: new Date(now.getTime() + 1000) },
  ]) {
    const value = record();
    Object.assign(value.session, patch);
    let readBinding = false;
    const dependencies = access(value);
    dependencies.readBinding = async () => {
      readBinding = true;
      return null;
    };
    await assert.rejects(requireAdministrator(dependencies), code("authentication_required"));
    assert.equal(readBinding, false);
  }
});

test("administración: el límite absoluto de ocho horas no depende de renovaciones", async () => {
  const value = record();
  value.session.expiresAt = new Date(now.getTime() + 86400000);
  const dependencies = access(value);
  dependencies.now = () => new Date(value.session.createdAt.getTime() + 28800000);
  await assert.rejects(requireAdministrator(dependencies), code("authentication_required"));
});

test("administración: rol enviado por el cliente no sustituye un vínculo habilitado", async () => {
  for (const binding of [
    null,
    {},
    { userId: "another-user", enabled: true },
    { userId: "synthetic-administrator", enabled: false },
  ]) {
    await assert.rejects(
      requireAdministrator(access({ ...record(), role: "admin" }, binding)),
      code("forbidden"),
    );
  }
});

test("administración: fallos de sesión, permisos y reloj son controlados y fail-closed", async () => {
  for (const key of ["readSession", "readBinding", "now"]) {
    const dependencies = access();
    dependencies[key] = () => {
      throw new Error("placeholder");
    };
    await assert.rejects(requireAdministrator(dependencies), (error) => {
      assert.equal(error.message.includes("placeholder"), false);
      return code("authentication_unavailable")(error);
    });
  }
});

test("administración: reautenticación reciente conserva el umbral de cinco minutos", async () => {
  assert.ok(await requireFreshAdministrator(access()));
  const value = record();
  value.session.createdAt = new Date(now.getTime() - 301000);
  await assert.rejects(requireFreshAdministrator(access(value)), code("reauthentication_required"));
});
