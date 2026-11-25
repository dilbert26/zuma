import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { verifyPassword } from "better-auth/crypto";
import {
  provisionAdministrator,
  provisioningConnectionConfig,
  PROVISIONING_MARKER,
} from "../../src/services/auth/provision-administrator.ts";
import {
  readHiddenLine,
  runInteractiveProvisioning,
} from "../../scripts/admin/provision-admin.mjs";
import { AUTH_SCHEMA_MARKER } from "../integration/schema-contract.mjs";

const ref = "emdbwbiybqbotwdtlula";
const authTables = [
  "admin_audit_events",
  "admin_auth_account",
  "admin_auth_rate_limit",
  "admin_auth_session",
  "admin_auth_user",
  "admin_auth_verification",
  "admin_identity",
];
const tableNames = [...authTables, "brands", "categories", "product_variants", "products"].sort();
function configuration() {
  const url = new URL(`postgresql://db.${ref}.supabase.co:5432/postgres`);
  url.username = "postgres";
  url.password = "placeholder";
  return {
    projectRef: ref,
    connectionUrl: url.href,
    ca: ["-----BEGIN CERTIFICATE-----", "FIXTURE", "-----END CERTIFICATE-----", ""].join("\n"),
  };
}
function credentials() {
  const password = ["frase", "sintetica", "solo", "para", "pruebas"].join(" ");
  return { email: "administrator@example.invalid", password, confirmation: password };
}
function permissions() {
  return tableNames.map((name) => ({
    name,
    relkind: "r",
    owner: "postgres",
    can_read: true,
    can_insert: true,
    privileges: !authTables.includes(name)
      ? ["INSERT", "SELECT", "UPDATE"]
      : ["admin_auth_session", "admin_auth_rate_limit"].includes(name)
        ? ["DELETE", "INSERT", "SELECT", "UPDATE"]
        : name === "admin_audit_events"
          ? ["INSERT", "SELECT"]
          : name === "admin_auth_verification"
            ? []
            : ["SELECT"],
  }));
}
function fixture(settings = {}, shared = { owner: null, rows: {} }) {
  const calls = [];
  const state = { connections: 0, closes: 0, rollbacks: 0, commits: 0, destinationChecks: 0 };
  const token = {};
  let pending;
  const result = (rows = [], command = "SELECT", rowCount = rows.length) => ({
    rows,
    command,
    rowCount,
  });
  const transport = {
    host: `db.${ref}.supabase.co`,
    port: 5432,
    user: "postgres",
    database: "postgres",
    encrypted: true,
    authorized: true,
    protocol: "TLSv1.3",
    ...settings.transport,
  };
  const client = {
    async connect() {
      state.connections++;
      if (settings.connectError) {
        throw new Error(credentials().password);
      }
    },
    async end() {
      state.closes++;
      if (shared.owner === token) {
        shared.owner = null;
      }
      if (settings.closeError) {
        throw new Error(credentials().password);
      }
    },
    transport: () => transport,
    async query(text, values) {
      calls.push({ text, values });
      if (settings.failOn && text.includes(settings.failOn)) {
        throw new Error(credentials().password);
      }
      if (text.startsWith("SELECT current_database")) {
        state.destinationChecks++;
        return result([
          {
            database: "postgres",
            role: "postgres",
            marker: PROVISIONING_MARKER,
            owner: "postgres",
            ssl: true,
            version: "TLSv1.3",
            ...settings.destination,
          },
        ]);
      }
      if (text === "BEGIN") {
        pending = structuredClone(shared.rows);
        return result([], "BEGIN", null);
      }
      if (text.startsWith("SET LOCAL") || text.startsWith("LOCK TABLE")) {
        return result([], "SET", null);
      }
      if (text.startsWith("SELECT pg_try_advisory_xact_lock")) {
        const acquired = !shared.owner && !settings.busy;
        if (acquired) {
          shared.owner = token;
        }
        return result([{ acquired }]);
      }
      if (text.startsWith("SELECT rolsuper")) {
        return result([
          {
            rolsuper: false,
            rolcreatedb: false,
            rolcreaterole: false,
            rolreplication: false,
            rolbypassrls: false,
            rolinherit: false,
            rolcanlogin: true,
            memberships: 0,
            usage: true,
            create_schema: false,
            ...settings.role,
          },
        ]);
      }
      if (text.startsWith("SELECT c.relname")) {
        return result(settings.permissions || permissions());
      }
      if (text.includes("JOIN zuma.admin_auth_account")) {
        return result([{ count: settings.badBinding ? "0" : "1" }]);
      }
      if (text.startsWith("SELECT count(*)::text AS count FROM zuma.")) {
        const name = text.split("zuma.")[1];
        return result([{ count: String((pending[name] || []).length) }]);
      }
      if (text.startsWith("INSERT")) {
        if (settings.onInsert) {
          await settings.onInsert();
        }
        const name = /INSERT INTO zuma\.([a-z_]+)/.exec(text)[1];
        pending[name] = [...(pending[name] || []), values];
        if (name === "admin_identity" && settings.changeTransport) {
          transport.authorized = false;
        }
        return result([], "INSERT", settings.incomplete ? 0 : 1);
      }
      if (text === "ROLLBACK") {
        state.rollbacks++;
        pending = undefined;
        if (shared.owner === token) {
          shared.owner = null;
        }
        return result([], "ROLLBACK", null);
      }
      if (text === "COMMIT") {
        state.commits++;
        if (settings.commitError) {
          throw new Error(credentials().password);
        }
        if (settings.commitResponse) {
          return result([], settings.commitResponse, null);
        }
        shared.rows = pending;
        pending = undefined;
        shared.owner = null;
        return result([], "COMMIT", null);
      }
      throw new Error("Consulta no simulada");
    },
  };
  return { client, calls, state, shared, factory: () => client };
}

test("aprovisionamiento: contrato fijado coincide con las migraciones revisadas", () => {
  assert.equal(PROVISIONING_MARKER, AUTH_SCHEMA_MARKER);
});
test("aprovisionamiento: hash oficial, tres INSERT parametrizados y un COMMIT sin sesión", async () => {
  const f = fixture();
  const result = await provisionAdministrator(configuration(), credentials(), f.factory);
  assert.equal(result.code, 0);
  assert.equal(result.commitConfirmed, true);
  assert.equal(result.connectionClosed, true);
  assert.equal(result.connectionAttempted, true);
  assert.equal(result.connectionOpened, true);
  const inserts = f.calls.filter((c) => c.text.startsWith("INSERT"));
  assert.equal(inserts.length, 3);
  assert.equal(f.state.commits, 1);
  assert.equal(f.state.destinationChecks, 6);
  for (const index of f.calls.keys()) {
    if (f.calls[index].text.startsWith("INSERT") || f.calls[index].text === "COMMIT") {
      assert.equal(f.calls[index - 1].text.startsWith("SELECT current_database"), true);
    }
  }
  const user = f.shared.rows.admin_auth_user[0];
  const account = f.shared.rows.admin_auth_account[0];
  assert.equal(account[1] === user[0], true);
  assert.equal(f.shared.rows.admin_identity[0][0] === user[0], true);
  assert.equal(await verifyPassword({ hash: account[2], password: credentials().password }), true);
  // Marcador de ejemplo documentado por Betterleaks; nunca una credencial operativa.
  assert.equal(await verifyPassword({ hash: account[2], password: "forbidden_value" }), false);
  assert.equal(
    inserts.every((c) => !c.text.includes(credentials().email)),
    true,
  );
  assert.equal(
    f.calls.some((c) => c.values?.includes(credentials().password)),
    false,
  );
  assert.equal(f.shared.rows.admin_auth_session, undefined);
  assert.equal(JSON.stringify(result).includes(credentials().password), false);
  assert.equal(JSON.stringify(result).includes(credentials().email), false);
  assert.equal(f.state.closes, 1);
});
for (const [name, change, reason] of [
  ["correo inválido", { email: "invalid" }, "email_invalid"],
  ["campo adicional", { role: "admin" }, "credentials_invalid"],
  [
    "contraseña corta",
    { password: "placeholder", confirmation: "placeholder" },
    "password_too_short",
  ],
  ["confirmación distinta", { confirmation: "different" }, "password_confirmation_mismatch"],
  [
    "contraseña demasiado larga",
    { password: "x".repeat(129), confirmation: "x".repeat(129) },
    "password_too_long",
  ],
]) {
  test(`aprovisionamiento: rechaza ${name} antes de conectar`, async () => {
    const f = fixture();
    const r = await provisionAdministrator(
      configuration(),
      { ...credentials(), ...change },
      f.factory,
    );
    assert.equal(r.reason, reason);
    assert.equal(r.code, 2);
    assert.equal(f.state.connections, 0);
    assert.equal(r.connectionAttempted, false);
    assert.equal(r.connectionOpened, false);
    assert.equal(r.connectionClosed, null);
  });
}
test("aprovisionamiento: normaliza solo el correo y preserva la contraseña", async () => {
  const f = fixture();
  const input = credentials();
  input.email = "  Administrator@Example.Invalid  ";
  input.password = " " + input.password + " ";
  input.confirmation = input.password;
  const r = await provisionAdministrator(configuration(), input, f.factory);
  assert.equal(r.code, 0);
  assert.equal(f.shared.rows.admin_auth_user[0][2], credentials().email);
  assert.equal(
    await verifyPassword({
      hash: f.shared.rows.admin_auth_account[0][2],
      password: input.password,
    }),
    true,
  );
});
for (const mode of ["original", "runtime", "transaction", "query", "empty", "invalidCA"]) {
  test(`configuración privada: bloquea ${mode} sin conexión`, async () => {
    const c = configuration(),
      url = new URL(c.connectionUrl);
    if (mode === "original") {
      c.projectRef = "original";
    }
    if (mode === "runtime") {
      url.username = "zuma_app";
    }
    if (mode === "transaction") {
      url.port = "6543";
    }
    if (mode === "query") {
      url.search = "sslmode=disable";
    }
    if (mode === "empty") {
      url.password = "";
    }
    if (mode === "invalidCA") {
      c.ca = "not-a-certificate";
    }
    c.connectionUrl = url.href;
    const f = fixture(),
      r = await provisionAdministrator(c, credentials(), f.factory);
    assert.equal(r.reason, "configuration_invalid");
    assert.equal(f.state.connections, 0);
  });
}
test("configuración privada: acepta solo Session pooler con referencia exacta", () => {
  const c = configuration(),
    url = new URL(c.connectionUrl);
  url.hostname = "aws-0-fixture.pooler.supabase.com";
  url.username = "postgres." + ref;
  c.connectionUrl = url.href;
  assert.equal(provisioningConnectionConfig(c).user, url.username);
  url.username = "postgres.other";
  c.connectionUrl = url.href;
  assert.throws(() => provisioningConnectionConfig(c), /Aprovisionamiento bloqueado/);
});
for (const change of [
  { authorized: false },
  { encrypted: false },
  { protocol: "TLSv1.2" },
  { user: "zuma_app" },
  { host: "other.invalid" },
]) {
  test(`destino: bloquea canal ${Object.keys(change)[0]}`, async () => {
    const f = fixture({ transport: change }),
      r = await provisionAdministrator(configuration(), credentials(), f.factory);
    assert.equal(r.reason, "destination_or_client_tls_unverified");
    assert.equal(f.state.commits, 0);
    assert.equal(f.state.closes, 1);
    assert.equal(r.connectionAttempted, true);
    assert.equal(r.connectionOpened, true);
  });
}
for (const change of [
  { ssl: false },
  { version: "TLSv1.2" },
  { marker: "other" },
  { role: "zuma_app" },
]) {
  test(`destino: bloquea identidad remota ${Object.keys(change)[0]}`, async () => {
    const f = fixture({ destination: change }),
      r = await provisionAdministrator(configuration(), credentials(), f.factory);
    assert.equal(r.reason, "destination_schema_or_upstream_tls_unverified");
    assert.equal(f.state.commits, 0);
  });
}
for (const [name, settings] of [
  ["rol elevado", { role: { rolsuper: true } }],
  [
    "permisos extra",
    {
      permissions: permissions().map((row) => ({
        ...row,
        privileges: [...row.privileges, "TRUNCATE"],
      })),
    },
  ],
  ["tabla ausente", { permissions: permissions().slice(1) }],
  ["INSERT incompleto", { incomplete: true }],
  ["vínculo incorrecto", { badBinding: true }],
  ["destino alterado", { changeTransport: true }],
  ["fallo de conexión", { connectError: true }],
  ["fallo de escritura", { failOn: "INSERT INTO zuma.admin_auth_account" }],
]) {
  test(`transacción: ${name} bloquea sin persistencia parcial`, async () => {
    const f = fixture(settings),
      r = await provisionAdministrator(configuration(), credentials(), f.factory);
    assert.equal(r.code, 2);
    assert.equal(f.state.commits, 0);
    assert.deepEqual(f.shared.rows, {});
    assert.equal(f.state.closes, 1);
    assert.equal(JSON.stringify(r).includes(credentials().password), false);
    assert.equal(r.connectionAttempted, true);
    assert.equal(r.connectionOpened, !settings.connectError);
    if (!settings.connectError) {
      assert.equal(r.rollbackConfirmed, true);
    }
  });
}
for (const table of authTables) {
  test(`primer administrador: bloquea datos previos en ${table}`, async () => {
    const shared = { owner: null, rows: { [table]: [["synthetic-existing"]] } };
    const f = fixture({}, shared),
      r = await provisionAdministrator(configuration(), credentials(), f.factory);
    assert.equal(r.reason, "authentication_not_empty");
    assert.equal(r.rollbackConfirmed, true);
    assert.equal(
      f.calls.some((c) => c.text.startsWith("INSERT")),
      false,
    );
    assert.equal(shared.rows[table].length, 1);
  });
}
test("primer administrador: dos ejecuciones simultáneas no crean dos identidades", async () => {
  let reached, release;
  const entered = new Promise((r) => {
    reached = r;
  });
  const wait = new Promise((r) => {
    release = r;
  });
  const shared = { owner: null, rows: {} };
  const first = fixture(
    {
      onInsert: async () => {
        reached();
        await wait;
      },
    },
    shared,
  );
  const second = fixture({}, shared);
  const pending = provisionAdministrator(configuration(), credentials(), first.factory);
  try {
    await entered;
    const r = await provisionAdministrator(configuration(), credentials(), second.factory);
    assert.equal(r.reason, "provisioning_already_running");
    assert.equal(r.rollbackConfirmed, true);
  } finally {
    release();
  }
  assert.equal((await pending).code, 0);
  assert.equal(shared.rows.admin_identity.length, 1);
  assert.equal(shared.owner, null);
  const third = fixture({}, shared);
  assert.equal(
    (await provisionAdministrator(configuration(), credentials(), third.factory)).reason,
    "authentication_not_empty",
  );
});
for (const settings of [{ commitError: true }, { commitResponse: "ROLLBACK" }]) {
  test("COMMIT incierto: no repite ni afirma éxito o rollback confirmado", async () => {
    const f = fixture(settings),
      r = await provisionAdministrator(configuration(), credentials(), f.factory);
    assert.equal(r.reason, "commit_outcome_uncertain");
    assert.equal(r.code, 2);
    assert.equal(r.commitAttempted, true);
    assert.equal(r.commitConfirmed, false);
    assert.equal(r.rollbackConfirmed, false);
    assert.equal(f.state.commits, 1);
    assert.equal(f.state.rollbacks, 0);
    assert.equal(f.state.closes, 1);
  });
}
test("limpieza: fallo de ROLLBACK no oculta fallo principal", async () => {
  const f = fixture({ badBinding: true, failOn: "ROLLBACK" });
  const r = await provisionAdministrator(configuration(), credentials(), f.factory);
  assert.equal(r.code, 2);
  assert.equal(r.reason, "administrator_binding_unverified");
  assert.equal(r.rollbackConfirmed, false);
  assert.equal(r.connectionClosed, true);
});
test("limpieza: COMMIT confirmado y cierre fallido no autoriza reintento", async () => {
  const f = fixture({ closeError: true }),
    r = await provisionAdministrator(configuration(), credentials(), f.factory);
  assert.equal(r.code, 2);
  assert.equal(r.reason, "committed_cleanup_failed");
  assert.equal(r.commitConfirmed, true);
});

function terminal() {
  const input = new PassThrough();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (value) => {
    input.isRaw = value;
  };
  input.pause();
  let visible = "";
  const output = {
    isTTY: true,
    write: (value) => {
      visible += value;
    },
  };
  return { input, output, visible: () => visible };
}
function typeLine(input, text) {
  input.write(Buffer.from(text + "\r"));
}
test("terminal: entrada y retroceso sin eco; restaura raw y listeners", async () => {
  const t = terminal(),
    signals = process.listenerCount("SIGTERM");
  const promise = readHiddenLine(t.input, t.output, "Entrada privada: ");
  const text = credentials().password;
  t.input.write(Buffer.from(text + "x\u007f\r"));
  assert.equal((await promise) === text, true);
  assert.equal(t.visible().includes(text), false);
  assert.equal(t.input.isRaw, false);
  assert.equal(t.input.listenerCount("data"), 0);
  assert.equal(process.listenerCount("SIGTERM"), signals);
});
for (const mode of ["cancel", "eof", "error", "signal", "limit", "control", "timeout"]) {
  test(`terminal: ${mode} cancela sin revelar valores y restaura estado`, async () => {
    const t = terminal();
    const promise = readHiddenLine(
      t.input,
      t.output,
      "Entrada: ",
      5,
      mode === "timeout" ? 5 : 1000,
    );
    const reasons = {
      cancel: "input_cancelled",
      eof: "input_ended",
      error: "input_terminal_error",
      signal: "input_cancelled",
      limit: "input_too_long",
      control: "input_control_unsupported",
      timeout: "input_timed_out",
    };
    const rejected = assert.rejects(promise, (error) => error.reason === reasons[mode]);
    if (mode === "cancel") {
      t.input.write(Buffer.from("\u0003"));
    }
    if (mode === "eof") {
      t.input.emit("end");
    }
    if (mode === "error") {
      t.input.emit("error", new Error("synthetic"));
    }
    if (mode === "signal") {
      process.emit("SIGTERM");
    }
    if (mode === "limit") {
      t.input.write(Buffer.from("x".repeat(6) + "\r"));
    }
    if (mode === "control") {
      t.input.write(Buffer.from("\u0000\r"));
    }
    await rejected;
    assert.equal(t.input.isRaw, false);
    assert.equal(t.input.listenerCount("data"), 0);
  });
}
test("terminal: entrada redirigida bloqueada sin fallback", async () => {
  const t = terminal();
  t.input.isTTY = false;
  await assert.rejects(
    readHiddenLine(t.input, t.output, "Entrada: "),
    (error) => error.reason === "interactive_terminal_required",
  );
});
test("CLI: exige flag único; no acepta secretos por argumentos", async () => {
  for (const args of [[], ["--password", "placeholder"], ["--execute-development", "extra"]]) {
    const t = terminal();
    const result = await runInteractiveProvisioning({ ...t, args, provision: () => assert.fail() });
    assert.equal(result.code, 2);
    assert.equal(t.visible(), "");
  }
});
test("CLI: referencia equivocada no solicita credenciales ni ejecuta trabajo", async () => {
  const t = terminal();
  const promise = runInteractiveProvisioning({
    ...t,
    args: ["--execute-development"],
    provision: () => assert.fail(),
  });
  typeLine(t.input, "wrong-project");
  assert.equal((await promise).reason, "destination_confirmation_failed");
  assert.equal(t.visible().includes("Contraseña"), false);
});
test("CLI: flujo completo con ejecutor simulado y ninguna entrada visible", async () => {
  const t = terminal();
  let received;
  const promise = runInteractiveProvisioning({
    ...t,
    args: ["--execute-development"],
    provision: async (value) => {
      received = value;
      return { code: 0, reason: "synthetic_provisioned" };
    },
  });
  for (const text of [
    ref,
    credentials().email,
    credentials().password,
    credentials().confirmation,
  ]) {
    typeLine(t.input, text);
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal((await promise).code, 0);
  assert.equal(received.email === credentials().email, true);
  assert.equal(received.password === credentials().password, true);
  assert.equal(t.visible().includes(credentials().email), false);
  assert.equal(t.visible().includes(credentials().password), false);
});
test("preservación: sin HTTP, sin fallback original ni registro público habilitado", async () => {
  const cli = await readFile(
    new URL("../../scripts/admin/provision-admin.mjs", import.meta.url),
    "utf8",
  );
  const auth = await readFile(new URL("../../src/lib/auth.ts", import.meta.url), "utf8");
  assert.equal(cli.includes("process.env.DATABASE_URL"), false);
  assert.equal(cli.includes('.env.local"'), false);
  assert.equal(/createServer|signUpEmail|listen\(/.test(cli), false);
  assert.equal(auth.includes("disableSignUp: true"), true);
  assert.equal(auth.includes('"/sign-up/email"'), true);
});

test("motor: versión instalada fijada a 1.7.28", async () => {
  const metadata = JSON.parse(
    await readFile(new URL("../../node_modules/better-auth/package.json", import.meta.url), "utf8"),
  );
  assert.equal(metadata.version, "1.7.28");
});

for (const args of [[], ["--execute-development"]]) {
  test(`CLI real: ${args.length ? "sin TTY" : "sin autorización"} bloquea antes de leer configuración`, () => {
    const child = spawnSync(
      process.execPath,
      [
        "--conditions=react-server",
        fileURLToPath(new URL("../../scripts/admin/provision-admin.mjs", import.meta.url)),
        ...args,
      ],
      { shell: false, input: "", encoding: "utf8", timeout: 5000, maxBuffer: 65536 },
    );
    assert.equal(child.error === undefined, true);
    assert.equal(child.status, 2);
    const result = JSON.parse(child.stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(result.code, 2);
    assert.equal(
      result.reason,
      args.length ? "interactive_terminal_required" : "explicit_execution_required",
    );
  });
}
