import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { installDestinationGuard } from "../integration/destination-guard.mjs";
import {
  DevelopmentTargetError,
  validateDevelopmentConnection,
  verifyDevelopmentSession,
} from "../integration/remote-target.mjs";

const ref = "abcdefghijklmnopqrst";
const target = {
  projectName: "zuma-development",
  projectRef: ref,
  originalProjectRefSha256: createHash("sha256").update("another-project").digest("hex"),
  migrationSha256: "a".repeat(64),
};
const connection = Object.assign(
  new URL("postgresql://aws-0-example.pooler.supabase.com:5432/postgres"),
  {
    username: "postgres." + ref,
    // Marcador de ejemplo; no es una credencial de servicio.
    password: "placeholder",
  },
).href;
const blocked = (reason) => (error) =>
  error instanceof DevelopmentTargetError && error.reason === reason;

test("destino remoto: acepta únicamente el pooler de sesión y la referencia fijada", () => {
  const config = validateDevelopmentConnection(target, connection);
  assert.equal(config.port, 5432);
  assert.equal(config.runtimeUser, `zuma_app.${ref}`);
  assert.equal(config.database, "postgres");
});
test("destino remoto: conexión directa exige el hostname específico del proyecto", () => {
  const config = validateDevelopmentConnection(
    target,
    `postgresql://postgres:synthetic-password@db.${ref}.supabase.co:5432/postgres`,
  );
  assert.equal(config.runtimeUser, "zuma_app");
});
test("destino remoto: una referencia no revisada impide configurar una conexión", () => {
  assert.throws(
    () => validateDevelopmentConnection({ ...target, projectRef: null }, connection),
    blocked("target_not_pinned"),
  );
});
test("destino remoto: el proyecto original está prohibido aunque cambie su etiqueta", () => {
  assert.throws(
    () =>
      validateDevelopmentConnection(
        {
          ...target,
          originalProjectRefSha256: createHash("sha256").update(ref).digest("hex"),
        },
        connection,
      ),
    blocked("original_project_forbidden"),
  );
});
test("destino remoto: rechaza referencia ajena, hostname externo y rol runtime como admin", () => {
  for (const value of [
    connection.replace(ref, "zyxwvutsrqponmlkjihg"),
    connection.replace("aws-0-example.pooler.supabase.com", "example.invalid"),
    connection.replace("postgres.", "zuma_app."),
  ]) {
    assert.throws(
      () => validateDevelopmentConnection(target, value),
      blocked("project_reference_mismatch"),
    );
  }
});
test("destino remoto: no acepta pooler transaccional ni opciones TLS en la URL", () => {
  for (const value of [
    connection.replace(":5432/", ":6543/"),
    connection + "?sslmode=disable",
    connection + "?sslmode=require",
    connection + "#fragment",
  ]) {
    assert.throws(
      () => validateDevelopmentConnection(target, value),
      blocked("connection_invalid"),
    );
  }
});
test("destino remoto: errores de configuración no incluyen la URL ni su contraseña", () => {
  try {
    validateDevelopmentConnection(target, connection.replace("/postgres", "/other"));
    assert.fail("Debía bloquear");
  } catch (error) {
    assert.ok(error instanceof DevelopmentTargetError);
    assert.ok(
      !error.message.includes("synthetic-password") && !error.message.includes("postgresql://"),
    );
    assert.equal(error.cause, undefined);
  }
});
test("destino remoto: la sesión de preflight exige TLS autorizado e identidad de lectura", () => {
  const identity = { database: "postgres", role: "postgres", readOnly: "on" };
  const tls = { encrypted: true, authorized: true };
  assert.doesNotThrow(() => verifyDevelopmentSession(identity, tls));
  for (const [actualIdentity, actualTLS] of [
    [{ ...identity, role: "zuma_app" }, tls],
    [{ ...identity, readOnly: "off" }, tls],
    [identity, { ...tls, authorized: false }],
    [identity, { ...tls, encrypted: false }],
  ]) {
    assert.throws(
      () => verifyDevelopmentSession(actualIdentity, actualTLS),
      blocked("session_identity_unverified"),
    );
  }
});

test("guarda de destino: verifica antes de enviar una escritura", async () => {
  const events = [];
  const client = {
    query: async (sql, values) => {
      events.push(sql);
      return { values };
    },
  };
  installDestinationGuard(client, async () => {
    events.push("verify");
  });
  assert.deepEqual(await client.query("INSERT INTO fixture VALUES ($1)", [1]), { values: [1] });
  assert.deepEqual(events, ["verify", "INSERT INTO fixture VALUES ($1)"]);
});
test("guarda de destino: una discrepancia bloquea sin enviar SQL", async () => {
  let sent = false;
  const client = {
    query: async () => {
      sent = true;
    },
  };
  installDestinationGuard(client, async () => {
    throw new DevelopmentTargetError("destination_session_mismatch");
  });
  await assert.rejects(
    () => client.query("UPDATE fixture SET value=$1", [1]),
    blocked("destination_session_mismatch"),
  );
  assert.equal(sent, false);
});
test("guarda de destino: conserva callbacks utilizados por pg.Pool", async () => {
  const events = [];
  const client = {
    query: async () => {
      events.push("sql");
      return { rowCount: 1 };
    },
  };
  installDestinationGuard(client, async () => {
    events.push("verify");
  });
  const result = await new Promise((resolve, reject) =>
    client.query("DELETE FROM fixture WHERE id=$1", [1], (error, value) =>
      error ? reject(error) : resolve(value),
    ),
  );
  assert.equal(result.rowCount, 1);
  assert.deepEqual(events, ["verify", "sql"]);
});
test("guarda de destino: ROLLBACK permanece disponible tras un fallo", async () => {
  let checked = false;
  const client = { query: async (sql) => ({ command: sql }) };
  installDestinationGuard(client, async () => {
    checked = true;
    throw Error("synthetic");
  });
  assert.equal((await client.query("ROLLBACK")).command, "ROLLBACK");
  assert.equal(checked, false);
});
test("guarda de destino: COMMIT requiere verificación antes de confirmar", async () => {
  let checked = false;
  const client = {
    query: async () => {
      assert.equal(checked, true);
      return { command: "COMMIT" };
    },
  };
  installDestinationGuard(client, async () => {
    checked = true;
  });
  assert.equal((await client.query("COMMIT")).command, "COMMIT");
});
test("guarda de destino: un bloque SQL con BEGIN no elude la verificación", async () => {
  let sent = false;
  const client = {
    query: async () => {
      sent = true;
    },
  };
  installDestinationGuard(client, async () => {
    throw new DevelopmentTargetError("destination_session_mismatch");
  });
  await assert.rejects(
    () => client.query("BEGIN; CREATE TABLE fixture(id integer); COMMIT;"),
    blocked("destination_session_mismatch"),
  );
  assert.equal(sent, false);
});
