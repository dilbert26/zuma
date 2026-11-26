import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import pg from "pg";
import { NextRequest } from "next/server.js";
import { buildDevelopmentAuthOptions } from "../../src/lib/auth.ts";
import { developmentPoolConfig } from "../../src/config/development-database.ts";
import {
  handleAdministrativeAuth,
  assertSameOrigin,
  readAdminJson,
} from "../../src/services/auth/http.ts";

const origin = "http://localhost:3000";
function request(operation, body = {}, headers = {}) {
  return new Request(`${origin}/api/auth/${operation}`, {
    method: "POST",
    headers: { "content-type": "application/json", origin, host: new URL(origin).host, ...headers },
    body: JSON.stringify(body),
  });
}
async function fixture(authOrigin = origin) {
  const connection = new URL("postgresql://db.emdbwbiybqbotwdtlula.supabase.co:5432/postgres");
  connection.username = "zuma_app";
  connection.password = "placeholder";
  const config = {
    environment: "development",
    projectRef: "emdbwbiybqbotwdtlula",
    connectionUrl: connection.href,
    ca: ["-----BEGIN CERTIFICATE-----", "FIXTURE", "-----END CERTIFICATE-----", ""].join("\n"),
  };
  const pool = new pg.Pool(developmentPoolConfig(config));
  pool.connect = () => assert.fail("PostgreSQL prohibido en estas pruebas");
  const options = buildDevelopmentAuthOptions(
    { origin: authOrigin, signingKey: "abcdefghijklmnopqrstuvwxyz0123456789".repeat(2) },
    config,
    pool,
  );
  const db = Object.fromEntries(
    [
      "admin_auth_user",
      "admin_auth_account",
      "admin_auth_session",
      "admin_auth_verification",
      "admin_auth_rate_limit",
    ].map((key) => [key, []]),
  );
  const auth = betterAuth({ ...options, database: memoryAdapter(db) });
  const context = await auth.$context;
  const password = randomBytes(24).toString("hex");
  const user = await context.internalAdapter.createUser({
    name: "Administrador sintético",
    email: "owner@example.invalid",
    emailVerified: false,
  });
  await context.internalAdapter.createAccount({
    userId: user.id,
    accountId: user.id,
    providerId: "credential",
    password: await context.password.hash(password),
  });
  let enabled = true;
  const dependencies = {
    origin: authOrigin,
    handler: (input) => auth.handler(input),
    access: (headers) => ({
      readSession: () => auth.api.getSession({ headers, query: { disableCookieCache: true } }),
      readBinding: async () => ({ userId: user.id, enabled }),
    }),
    revoke: async (id, userId, all) => {
      const active = db.admin_auth_session;
      active.splice(
        0,
        active.length,
        ...active.filter((row) => (all ? row.user_id !== userId : row.id !== id)),
      );
    },
    sessionExists: async (id, userId, all) =>
      db.admin_auth_session.some((row) => (all ? row.user_id === userId : row.id === id)),
  };
  return {
    auth,
    db,
    dependencies,
    password,
    email: user.email,
    pool,
    disable: () => {
      enabled = false;
    },
  };
}
async function login(f) {
  const { password, email } = f;
  return handleAdministrativeAuth(
    request("sign-in/email", { email, password }),
    "sign-in/email",
    f.dependencies,
  );
}
const loopbackOrigin = "http://127.0.0.1:3001";
function nextRequest(target = loopbackOrigin, changes = {}, body = {}) {
  const headers = new Headers({
    "content-type": "application/json",
    origin: target,
    host: new URL(target).host,
  });
  for (const [key, value] of Object.entries(changes)) {
    if (value === null) {
      headers.delete(key);
    } else {
      headers.set(key, value);
    }
  }
  return new NextRequest(`${target}/api/auth/sign-in/email`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

test("NextRequest: normalización interna conserva Origin y Host numéricos exactos", () => {
  const incoming = nextRequest();
  assert.equal(new URL(incoming.url).origin, "http://localhost:3001");
  assert.equal(incoming.headers.get("origin"), loopbackOrigin);
  assert.equal(incoming.headers.get("host"), "127.0.0.1:3001");
  assert.doesNotThrow(() => assertSameOrigin(incoming, loopbackOrigin));
  assert.doesNotThrow(() => assertSameOrigin(nextRequest(origin), origin));
  const httpsOrigin = "https://admin.example.invalid";
  assert.doesNotThrow(() => assertSameOrigin(nextRequest(httpsOrigin), httpsOrigin));
});

const rejectedOrigins = [
  ["origen externo", loopbackOrigin, { origin: "https://attacker.example.invalid" }],
  ["alias del navegador", loopbackOrigin, { origin: "http://localhost:3001" }],
  ["puerto del navegador", loopbackOrigin, { origin: "http://127.0.0.1:3002" }],
  ["esquema del navegador", loopbackOrigin, { origin: "https://127.0.0.1:3001" }],
  ["origen opaco", loopbackOrigin, { origin: "null" }],
  ["origen ausente", loopbackOrigin, { origin: null }],
  ["orígenes múltiples", loopbackOrigin, { origin: `${loopbackOrigin}, ${origin}` }],
  ["host externo", loopbackOrigin, { host: "attacker.example.invalid" }],
  ["alias en Host", loopbackOrigin, { host: "localhost:3001" }],
  ["puerto en Host", loopbackOrigin, { host: "127.0.0.1:3002" }],
  ["Host ausente", loopbackOrigin, { host: null }],
  ["Host múltiple", loopbackOrigin, { host: "127.0.0.1:3001, localhost:3001" }],
  ["navegación cross-site", loopbackOrigin, { "sec-fetch-site": "cross-site" }],
  ["tipo de cuerpo", loopbackOrigin, { "content-type": "text/plain" }],
  [
    "URL con puerto ajeno",
    "http://127.0.0.1:3002",
    { origin: loopbackOrigin, host: "127.0.0.1:3001" },
  ],
  ["URL con esquema ajeno", "https://127.0.0.1:3001", { origin: loopbackOrigin }],
  [
    "URL externa con Host falsificado",
    "http://attacker.example.invalid:3001",
    { origin: loopbackOrigin, host: "127.0.0.1:3001" },
  ],
  ["otro loopback", "http://127.0.0.2:3001", { origin: loopbackOrigin }],
  ["IPv6 no autorizado", "http://[::1]:3001", { origin: loopbackOrigin }],
  [
    "forwarded no sustituye Origin",
    loopbackOrigin,
    {
      origin: "https://attacker.example.invalid",
      "x-forwarded-host": "127.0.0.1:3001",
      "x-forwarded-proto": "http",
    },
  ],
  [
    "forwarded no sustituye Host",
    loopbackOrigin,
    {
      host: "attacker.example.invalid",
      "x-forwarded-host": "127.0.0.1:3001",
      forwarded: 'host="127.0.0.1:3001";proto=http',
    },
  ],
];
for (const [description, target, headers] of rejectedOrigins) {
  test(`NextRequest: rechaza ${description} antes del motor o la persistencia`, async () => {
    let calls = 0;
    const forbidden = async () => {
      calls++;
      throw new Error("Dependencia prohibida en solicitud rechazada");
    };
    for (const operation of ["sign-in/email", "sign-out", "revoke-all"]) {
      const incoming = nextRequest(target, headers);
      assert.throws(() => assertSameOrigin(incoming, loopbackOrigin), { status: 403 });
      const response = await handleAdministrativeAuth(incoming, operation, {
        origin: loopbackOrigin,
        handler: forbidden,
        access: () => ({ readSession: forbidden, readBinding: forbidden }),
        revoke: forbidden,
        sessionExists: forbidden,
      });
      assert.equal(response.status, 403);
      assert.equal(response.headers.getSetCookie().length, 0);
    }
    assert.equal(calls, 0);
  });
}

test("NextRequest: Better Auth real recibe solo el origen autorizado y opera en memoria", async () => {
  const f = await fixture(loopbackOrigin);
  let calls = 0;
  const original = f.dependencies.handler;
  f.dependencies.handler = (incoming) => {
    calls++;
    assert.equal(new URL(incoming.url).origin, loopbackOrigin);
    assert.equal(incoming.headers.get("origin"), loopbackOrigin);
    return original(incoming);
  };
  try {
    const response = await handleAdministrativeAuth(
      nextRequest(loopbackOrigin, {}, { email: f.email, password: f.password }),
      "sign-in/email",
      f.dependencies,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { success: true });
    assert.equal(calls, 1);
    assert.equal(f.db.admin_auth_session.length, 1);
    const invalid = await handleAdministrativeAuth(
      nextRequest(
        loopbackOrigin,
        { origin: "http://localhost:3001" },
        { email: f.email, password: f.password },
      ),
      "sign-in/email",
      f.dependencies,
    );
    assert.equal(invalid.status, 403);
    assert.equal(calls, 1);
    assert.equal(f.db.admin_auth_session.length, 1);
  } finally {
    await f.pool.end();
  }
});

const cookie = (response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(";")[0])
    .join("; ");

test("HTTP: origen ajeno, ausente y tipo de contenido ambiguo bloquean", () => {
  for (const headers of [
    { origin: "https://example.invalid" },
    { origin: "" },
    { "content-type": "text/plain" },
    { "sec-fetch-site": "cross-site" },
  ]) {
    assert.throws(() => assertSameOrigin(request("sign-in/email", {}, headers), origin));
  }
});
test("HTTP: límite de cuerpo durante lectura y JSON mal formado bloquean", async () => {
  await assert.rejects(readAdminJson(request("test", { data: "x".repeat(600) }), 64));
  await assert.rejects(readAdminJson(new Request(origin, { method: "POST", body: "{" })));
});
test("motor real con memoria: login, sesión de ocho horas y salida sin token ni contraseña", async () => {
  const f = await fixture();
  try {
    const response = await login(f);
    assert.equal(response.status, 200);
    const visible = await response.text();
    assert.deepEqual(JSON.parse(visible), { success: true });
    assert.ok(!visible.includes(f.password) && !visible.includes(f.email));
    assert.ok(
      response.headers
        .getSetCookie()
        .some((value) => /HttpOnly/i.test(value) && /SameSite=Lax/i.test(value)),
    );
    const current = await f.dependencies
      .access(new Headers({ cookie: cookie(response) }))
      .readSession();
    assert.ok(current);
    assert.ok(current.session.expiresAt - current.session.createdAt <= 8 * 3600000);
    assert.equal(f.db.admin_auth_user.length, 1);
  } finally {
    await f.pool.end();
  }
});
test("motor real con memoria: logout invalida la cookie original y elimina la sesión", async () => {
  const f = await fixture();
  try {
    const first = await login(f);
    assert.equal(first.status, 200);
    const headers = new Headers({ cookie: cookie(first) });
    assert.ok(await f.dependencies.access(headers).readSession());
    const response = await handleAdministrativeAuth(
      request("sign-out", {}, { cookie: headers.get("cookie") }),
      "sign-out",
      f.dependencies,
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).revoked, true);
    assert.equal(f.db.admin_auth_session.length, 0);
    assert.equal(await f.dependencies.access(headers).readSession(), null);
  } finally {
    await f.pool.end();
  }
});
test("motor real con memoria: borrado fallido o sesión superviviente nunca confirma logout", async () => {
  for (const mode of ["error", "noop"]) {
    const f = await fixture();
    try {
      const first = await login(f);
      assert.equal(first.status, 200);
      f.dependencies.revoke = async () => {
        if (mode === "error") {
          throw new Error("Error sintético");
        }
      };
      const response = await handleAdministrativeAuth(
        request("sign-out", {}, { cookie: cookie(first) }),
        "sign-out",
        f.dependencies,
      );
      assert.equal(response.status, 503);
      assert.notEqual((await response.json()).revoked, true);
      assert.equal(f.db.admin_auth_session.length, 1);
    } finally {
      await f.pool.end();
    }
  }
});
test("motor real con memoria: administrador deshabilitado no recibe una cookie", async () => {
  const f = await fixture();
  try {
    f.disable();
    const response = await login(f);
    assert.equal(response.status, 403);
    assert.equal(response.headers.getSetCookie().length, 0);
    assert.equal(f.db.admin_auth_session.length, 0);
  } finally {
    await f.pool.end();
  }
});
test("motor real con memoria: expiración y revocación de todas las sesiones", async () => {
  const f = await fixture();
  try {
    const first = await login(f),
      second = await login(f);
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);
    assert.equal(f.db.admin_auth_session.length, 2);
    const response = await handleAdministrativeAuth(
      request("revoke-all", {}, { cookie: cookie(first) }),
      "revoke-all",
      f.dependencies,
    );
    assert.equal(response.status, 200);
    assert.equal(f.db.admin_auth_session.length, 0);
    assert.equal(
      await f.dependencies.access(new Headers({ cookie: cookie(second) })).readSession(),
      null,
    );
    const third = await login(f);
    assert.equal(third.status, 200);
    f.db.admin_auth_session[0].expires_at = new Date(0);
    assert.equal(
      await f.dependencies.access(new Headers({ cookie: cookie(third) })).readSession(),
      null,
    );
  } finally {
    await f.pool.end();
  }
});
test("motor real con memoria: intentos inválidos limitados, registro y rutas no aprobadas bloqueados", async () => {
  const f = await fixture();
  try {
    for (let index = 0; index < 5; index++) {
      const password = randomBytes(24).toString("hex");
      const response = await handleAdministrativeAuth(
        request("sign-in/email", { email: f.email, password }),
        "sign-in/email",
        f.dependencies,
      );
      assert.equal(response.status, 401);
    }
    assert.equal((await login(f)).status, 429);
    for (const operation of ["sign-up/email", "reset-password", "update-user", "get-session"]) {
      assert.equal(
        (await handleAdministrativeAuth(request(operation), operation, f.dependencies)).status,
        404,
      );
    }
    assert.equal(f.db.admin_auth_user.length, 1);
    assert.equal(f.db.admin_auth_session.length, 0);
  } finally {
    await f.pool.end();
  }
});
