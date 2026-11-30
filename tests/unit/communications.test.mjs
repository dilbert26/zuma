import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ResendTransport, MailError } from "../../src/services/notifications/transport.ts";
import { OrderNotifications } from "../../src/services/notifications/orders.ts";
import { mailConfigurationSchema } from "../../src/schemas/mail.ts";
import { recoveryToken, recoveryResetSchema } from "../../src/schemas/password-recovery.ts";
import { loadMailConfiguration } from "../../src/config/mail.ts";
import { buildAdministrativeAuthOptions } from "../../src/lib/auth.ts";
import { verifyCommunicationsSource } from "../../scripts/db/communications-contract.mjs";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "../../src/config/development-schema.ts";
import { handleAdministrativeAuth } from "../../src/services/auth/http.ts";
import pg from "pg";
import { mailStatusMessage } from "../../src/config/commerce-labels.ts";

test("Panel de configuración: distingue correo pendiente, inválido y configurado sin certificar entrega", () => {
  const inactive = { mailUnavailable: false, notificationsEnabled: false, recoveryEnabled: false };
  assert.match(mailStatusMessage(inactive), /pendientes de un proveedor/);
  assert.match(
    mailStatusMessage({ ...inactive, mailUnavailable: true }),
    /permanecen deshabilitados/,
  );
  const configured = mailStatusMessage({
    ...inactive,
    notificationsEnabled: true,
    recoveryEnabled: true,
  });
  assert.match(configured, /configurado para avisos y recuperación/);
  assert.match(configured, /no acredita la recepción/);
  assert.doesNotMatch(configured, /pendientes de un proveedor/);
  for (const patch of [{ notificationsEnabled: true }, { recoveryEnabled: true }]) {
    assert.match(mailStatusMessage({ ...inactive, ...patch }), /incompleta/);
  }
  assert.match(
    mailStatusMessage({ mailUnavailable: true, notificationsEnabled: true, recoveryEnabled: true }),
    /permanecen deshabilitados/,
  );
});

const configuration = () => ({
  provider: "resend",
  apiKey: "re_" + randomBytes(32).toString("base64url"),
  from: "sender@example.invalid",
});
const message = {
  from: "sender@example.invalid",
  to: ["recipient@example.invalid"],
  subject: "Aviso sintético",
  text: "No es una solicitud comercial",
};
test("Correo: endpoint fijo, encabezado privado y aceptación estructurada", async () => {
  const config = configuration(),
    id = randomUUID();
  let calls = 0;
  const transport = new ResendTransport(config, async (url, options) => {
    calls++;
    assert.equal(url, "https://api.resend.com/emails");
    assert.equal(options.redirect, "error");
    assert.ok(
      options.headers.authorization === "Bearer " + config.apiKey,
      "La credencial debe enviarse solo en el encabezado privado",
    );
    assert.equal(options.headers["Idempotency-Key"], "zuma-order/synthetic");
    return Response.json({ id });
  });
  assert.equal(await transport.send(message, "zuma-order/synthetic"), id);
  assert.equal(calls, 1);
});
test("Correo: claves ausentes, de otro proveedor, controles y configuraciones incompletas bloquean", () => {
  for (const patch of [
    { apiKey: undefined },
    { apiKey: "corta" },
    { apiKey: "sb_secret_" + randomBytes(32).toString("hex") },
    { apiKey: "re_" + randomBytes(32).toString("hex") + "\r\n" },
    { provider: "otro" },
    { from: "invalido" },
  ]) {
    assert.equal(
      mailConfigurationSchema.safeParse({ ...configuration(), ...patch }).success,
      false,
    );
  }
});
test("Correo desactivado no abre archivos privados ni usa claves presentes por accidente", async () => {
  assert.equal(
    await loadMailConfiguration("/ruta-inexistente", {
      ZUMA_MAIL_ENABLED: "false",
      ZUMA_MAIL_API_KEY: "ignored",
    }),
    null,
  );
  await assert.rejects(
    loadMailConfiguration("/ruta-inexistente", {
      ZUMA_MAIL_ENABLED: "true",
      NODE_ENV: "production",
      ZUMA_ENVIRONMENT: "development",
    }),
    { reason: "unavailable" },
  );
});
for (const [name, response] of Object.entries({
  autenticacion: () => new Response("diagnóstico sintético", { status: 401 }),
  permisos: () => new Response(null, { status: 403 }),
  servidor: () => new Response(null, { status: 500 }),
  json: () => new Response("{"),
  sinIdentificador: () => Response.json({ ok: true }),
  excesiva: () => new Response("x".repeat(4097)),
})) {
  test(`Correo: respuesta ${name} nunca se presenta como aceptada ni expone el cuerpo`, async () => {
    const transport = new ResendTransport(configuration(), async () => response());
    await assert.rejects(
      transport.send(message, "synthetic"),
      (error) =>
        error instanceof MailError &&
        error.reason === "delivery_failed" &&
        !error.message.includes("diagnóstico"),
    );
  });
}
test("Correo: errores de red quedan redactados y no se reintentan automáticamente", async () => {
  let calls = 0;
  const transport = new ResendTransport(configuration(), async () => {
    calls++;
    throw new Error("diagnóstico sintético sensible");
  });
  await assert.rejects(transport.send(message, "synthetic"), { reason: "delivery_failed" });
  assert.equal(calls, 1);
});
test("Correo: TLS desactivado y remitente ajeno bloquean antes de enviar credenciales", async () => {
  let calls = 0;
  const transport = new ResendTransport(configuration(), async () => {
    calls++;
    return Response.json({ id: randomUUID() });
  });
  await assert.rejects(transport.send({ ...message, from: "other@example.invalid" }, "synthetic"));
  const previous = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  try {
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";
    await assert.rejects(transport.send(message, "synthetic"));
  } finally {
    if (previous === undefined) {
      delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    } else {
      process.env.NODE_TLS_REJECT_UNAUTHORIZED = previous;
    }
  }
  assert.equal(calls, 0);
});
test("Cola: envío tras claim confirmado; escritura incierta no genera otro correo", async () => {
  let committed = false,
    sends = 0;
  const id = randomUUID(),
    lease = randomUUID();
  const repository = {
    async claim() {
      committed = true;
      return { state: "claimed", id, lease, message };
    },
    async finish() {
      throw new Error("persistencia simulada incierta");
    },
  };
  const service = new OrderNotifications(
    repository,
    {
      async send() {
        assert.equal(committed, true);
        sends++;
        return randomUUID();
      },
    },
    message.from,
    "https://shop.example.invalid",
  );
  assert.equal(await service.notify(randomUUID()), "uncertain");
  assert.equal(sends, 1);
});
test("Cola: ocupado, aceptado y ventana vencida no realizan solicitudes externas", async () => {
  let sends = 0;
  for (const state of ["busy", "accepted", "expired"]) {
    const service = new OrderNotifications(
      {
        async claim() {
          return { state };
        },
      },
      {
        async send() {
          sends++;
          return randomUUID();
        },
      },
      message.from,
      "https://shop.example.invalid",
    );
    assert.equal(await service.notify(randomUUID()), state);
  }
  assert.equal(sends, 0);
});
test("Recuperación: token solo en fragmento exacto; rechaza campos adicionales", () => {
  const token = randomBytes(24).toString("base64url");
  assert.ok(recoveryToken("#token=" + token) === token);
  for (const fragment of [
    "",
    "#token=short",
    "#token=" + token + "&token=" + token,
    "#token=" + token + "&redirect=https://other.example.invalid",
  ]) {
    assert.equal(recoveryToken(fragment), null);
  }
  assert.equal(
    recoveryResetSchema.safeParse({
      token,
      newPassword: "x".repeat(15),
      email: "other@example.invalid",
    }).success,
    false,
  );
});
test("Motor: recuperación optativa mantiene revocación y registro público bloqueado", async () => {
  const pool = new pg.Pool();
  try {
    const input = {
      origin: "http://localhost:39471",
      signingKey: randomBytes(48).toString("base64url"),
    };
    const closed = buildAdministrativeAuthOptions(input, pool, true),
      open = buildAdministrativeAuthOptions(input, pool, true, {
        sendResetPassword: async () => {},
      });
    assert.equal(closed.onAPIError.throw, true);
    assert.ok(closed.disabledPaths.includes("/reset-password"));
    assert.ok(!open.disabledPaths.includes("/reset-password"));
    assert.ok(open.disabledPaths.includes("/sign-up/email"));
    assert.equal(open.emailAndPassword.revokeSessionsOnPasswordReset, true);
    assert.equal(open.emailAndPassword.resetPasswordTokenExpiresIn, 900);
    assert.equal(open.session.cookieCache.enabled, false);
  } finally {
    await pool.end();
  }
});
test("HTTP: origen externo y redirectTo arbitrario se rechazan antes del motor", async () => {
  let calls = 0;
  const origin = "http://localhost:39471",
    dependencies = {
      origin,
      recoveryEnabled: true,
      handler: async () => {
        calls++;
        throw new Error("Prohibido");
      },
    };
  for (const [body, source, status] of [
    [{ email: "synthetic@example.invalid" }, "https://other.example.invalid", 403],
    [
      { email: "synthetic@example.invalid", redirectTo: "https://other.example.invalid" },
      origin,
      400,
    ],
  ]) {
    const request = new Request(origin + "/api/auth/request-password-reset", {
      method: "POST",
      headers: { host: new URL(origin).host, origin: source, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(
      (await handleAdministrativeAuth(request, "request-password-reset", dependencies)).status,
      status,
    );
  }
  assert.equal(calls, 0);
});
test("HTTP: recuperación no enumera cuentas ante éxito, rechazo o fallo de correo", async () => {
  const origin = "http://localhost:39471";
  let expected;
  for (const mode of [200, 400, 500, "throw"]) {
    const response = await handleAdministrativeAuth(
      new Request(origin + "/api/auth/request-password-reset", {
        method: "POST",
        headers: { host: new URL(origin).host, origin, "content-type": "application/json" },
        body: JSON.stringify({ email: "synthetic@example.invalid" }),
      }),
      "request-password-reset",
      {
        origin,
        recoveryEnabled: true,
        handler: async () => {
          if (mode === "throw") {
            throw new Error("Fallo sintético sin datos privados");
          }
          return new Response(null, { status: mode });
        },
      },
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    expected ??= body;
    assert.deepEqual(body, expected);
  }
});
test("Contrato 7: huella fijada y trigger sin privilegios de propietario", async () => {
  const source = await readFile(
    new URL("../../src/db/migrations/0007_communications.sql", import.meta.url),
    "utf8",
  );
  assert.ok(verifyCommunicationsSource(source, DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER));
  assert.throws(() =>
    verifyCommunicationsSource(source + " ", DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER),
  );
  assert.ok(source.includes("SECURITY INVOKER"));
  assert.ok(!/GRANT UPDATE ON zuma.admin_auth_account|SECURITY DEFINER/.test(source));
});
