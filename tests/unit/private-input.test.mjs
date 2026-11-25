import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import {
  createPrivateInput,
  runInteractiveProvisioning,
} from "../../scripts/admin/provision-admin.mjs";
import {
  parseProvisioningEmail,
  parseProvisioningPassword,
  parseProvisioningConfirmation,
} from "../../src/services/auth/provision-administrator.ts";

const ref = "emdbwbiybqbotwdtlula";
const sample = ["texto", "sintetico", "para", "pruebas", "locales"].join(" ");
const email = "sample@example.invalid";
const tick = () => new Promise((resolve) => setImmediate(resolve));
function terminal() {
  const input = new PassThrough();
  input.isTTY = true;
  input.isRaw = false;
  input.setRawMode = (value) => {
    input.isRaw = value;
    return input;
  };
  input.pause();
  let visible = "";
  return {
    input,
    output: {
      isTTY: true,
      write: (value) => {
        visible += value;
      },
    },
    visible: () => visible,
  };
}
async function capture(parts, maximum = 256) {
  const t = terminal(),
    reader = createPrivateInput(t.input, t.output);
  try {
    const pending = reader.readLine("Entrada: ", maximum, 1000);
    const observed = pending.then(
      (value) => ({ value }),
      (error) => ({ reason: error.reason }),
    );
    for (const part of parts) {
      t.input.write(Buffer.from(part));
    }
    const result = await observed;
    return { ...result, visible: t.visible() };
  } finally {
    reader.close();
    t.input.destroy();
  }
}

for (const [name, text] of [
  ["símbolos ASCII", "sample+@%$!^&|<>(){}[]'\""],
  ["Unicode y acentos", "Texto sintético áéíóú ñ 👩‍💻"],
  ["BOM como parte expresa del contenido", "\ufeffTexto sintético sin transformación"],
]) {
  test(`entrada: conserva ${name} y nunca hace eco`, async () => {
    const r = await capture([text + "\r"]);
    assert.equal(r.value === text, true);
    assert.equal(r.visible.includes(text), false);
  });
}
test("entrada: conserva UTF-8 incluso con un carácter dividido entre bloques", async () => {
  const data = Buffer.from("ñ👩"),
    t = terminal(),
    reader = createPrivateInput(t.input, t.output);
  try {
    const promise = reader.readLine("Entrada: ");
    for (let i = 0; i < data.length; i++) {
      t.input.write(data.subarray(i, i + 1));
    }
    t.input.write(Buffer.from("\r"));
    assert.equal((await promise) === "ñ👩", true);
  } finally {
    reader.close();
    t.input.destroy();
  }
});
test("entrada: CR/LF fragmentado no completa vacía la siguiente pregunta", async () => {
  const t = terminal(),
    reader = createPrivateInput(t.input, t.output);
  try {
    const first = reader.readLine("Uno: ");
    t.input.write(Buffer.from("first\r"));
    assert.equal(await first, "first");
    const second = reader.readLine("Dos: ");
    t.input.write(Buffer.from("\n"));
    t.input.write(Buffer.from("second\r"));
    assert.equal(await second, "second");
    reader.assertComplete();
  } finally {
    reader.close();
    t.input.destroy();
  }
});
for (const ending of ["\r", "\n", "\r\n"]) {
  test(`entrada: conserva cuatro líneas pegadas con terminador ${JSON.stringify(ending)}`, async () => {
    const t = terminal(),
      reader = createPrivateInput(t.input, t.output);
    try {
      const first = reader.readLine("Uno: ");
      t.input.write(Buffer.from(["first", "second", "third", "fourth", ""].join(ending)));
      assert.equal(await first, "first");
      for (const expected of ["second", "third", "fourth"]) {
        assert.equal(await reader.readLine("Siguiente: "), expected);
      }
      reader.assertComplete();
    } finally {
      reader.close();
      t.input.destroy();
    }
  });
}
test("entrada: pegado delimitado conserva texto y espera a su cierre", async () => {
  const t = terminal(),
    reader = createPrivateInput(t.input, t.output);
  try {
    let resolved = false;
    const pending = reader.readLine("Entrada: ").then((value) => {
      resolved = true;
      return value;
    });
    t.input.write(Buffer.from("\u001b[200~" + sample + "\r"));
    await tick();
    assert.equal(resolved, false);
    t.input.write(Buffer.from("\u001b[201~"));
    assert.equal((await pending) === sample, true);
    reader.assertComplete();
  } finally {
    reader.close();
    t.input.destroy();
  }
});
test("entrada: secuencias de pegado pueden fragmentarse entre bloques", async () => {
  const r = await capture(["\u001b[2", "00~", sample, "\u001b[20", "1~", "\r"]);
  assert.equal(r.value === sample, true);
});
test("entrada: Ctrl+V literal rechaza toda la línea y permite un reintento explícito", async () => {
  const t = terminal(),
    reader = createPrivateInput(t.input, t.output);
  try {
    const first = reader.readLine("Entrada: ");
    const rejected = assert.rejects(first, (e) => e.reason === "input_paste_shortcut_unsupported");
    t.input.write(Buffer.from("prefix\u0016suffix\r"));
    await rejected;
    const second = reader.readLine("Reintento: ");
    t.input.write(Buffer.from(sample + "\r"));
    assert.equal((await second) === sample, true);
    assert.equal(t.visible().includes(sample), false);
  } finally {
    reader.close();
    t.input.destroy();
  }
});
test("entrada: Ctrl+U borra expresamente una línea rechazada antes de recuperarla", async () => {
  const r = await capture(["prefix\u0016discarded\u0015", sample + "\r"]);
  assert.equal(r.value === sample, true);
});
test("entrada: retroceso elimina un punto Unicode, sin normalizar el resto", async () => {
  const r = await capture([sample + "👩\u007f\r"]);
  assert.equal(r.value === sample, true);
});
for (const [name, sequence, reason] of [
  ["Alt/meta", "\u001b@", "input_key_unsupported"],
  ["flecha", "\u001b[D", "input_key_unsupported"],
  ["Suprimir", "\u001b[3~", "input_key_unsupported"],
  ["pegado sin inicio", "\u001b[201~", "input_paste_invalid"],
  ["pegado anidado", "\u001b[200~\u001b[200~", "input_paste_invalid"],
]) {
  test(`entrada: ${name} bloquea en vez de perder caracteres silenciosamente`, async () => {
    const r = await capture(["prefix", sequence]);
    assert.equal(r.reason, reason);
    assert.equal(Object.hasOwn(r, "value"), false);
  });
}
test("entrada: UTF-8 no válido bloquea", async () => {
  const r = await capture([Buffer.from([0xff])]);
  assert.equal(r.reason, "input_encoding_or_terminal_error");
});
test("entrada: un resto UTF-8 incompleto después de Enter impide continuar", async () => {
  const t = terminal(),
    reader = createPrivateInput(t.input, t.output);
  try {
    const first = reader.readLine("Entrada: ");
    t.input.write(Buffer.concat([Buffer.from("first\r"), Buffer.from([0xc3])]));
    await first;
    assert.equal(reader.hasBufferedInput(), true);
    assert.throws(
      () => reader.assertComplete(),
      (e) => e.reason === "input_encoding_or_terminal_error",
    );
  } finally {
    reader.close();
    t.input.destroy();
  }
});
test("entrada: limita memoria por bloque, línea y número de respuestas", async () => {
  assert.equal((await capture(["x".repeat(8193)])).reason, "input_buffer_limit");
  assert.equal((await capture(["x".repeat(257) + "\r"])).reason, "input_too_long");
  assert.equal((await capture(["1\r2\r3\r4\r5\r"])).reason, "input_buffer_limit");
});
test("entrada: contenido extra después de la última respuesta bloquea", async () => {
  const t = terminal(),
    reader = createPrivateInput(t.input, t.output);
  try {
    const first = reader.readLine("Entrada: ");
    t.input.write(Buffer.from("first\rstray"));
    await first;
    assert.throws(
      () => reader.assertComplete(),
      (e) => e.reason === "input_unexpected_remainder",
    );
  } finally {
    reader.close();
    t.input.destroy();
  }
});
test("entrada: cierre es idempotente, elimina manejadores y restaura raw/pausa", async () => {
  const t = terminal(),
    before = process.listenerCount("SIGTERM"),
    reader = createPrivateInput(t.input, t.output);
  const pending = reader.readLine("Entrada: ");
  const rejected = assert.rejects(pending, (e) => e.reason === "input_cancelled");
  reader.close();
  reader.close();
  await rejected;
  assert.equal(t.input.isRaw, false);
  assert.equal(t.input.isPaused(), true);
  assert.equal(t.input.listenerCount("data"), 0);
  assert.equal(process.listenerCount("SIGTERM"), before);
  t.input.destroy();
});

test("entrada: no comparte credenciales con otro consumidor de stdin", () => {
  const t = terminal(),
    reader = createPrivateInput(t.input, t.output);
  try {
    assert.throws(
      () => createPrivateInput(t.input, t.output),
      (e) => e.reason === "input_already_consumed",
    );
  } finally {
    reader.close();
    t.input.destroy();
  }
});

test("entrada: bloqueo si el terminal no confirma el modo sin eco", () => {
  const t = terminal();
  t.input.setRawMode = () => {};
  assert.throws(
    () => createPrivateInput(t.input, t.output),
    (e) => e.reason === "input_terminal_error",
  );
  assert.equal(t.input.listenerCount("data"), 0);
  t.input.destroy();
});

test("CLI: no conecta si falla la restauración del terminal", async () => {
  const t = terminal();
  t.input.setRawMode = (value) => {
    if (!value) {
      throw new Error("synthetic terminal failure");
    }
    t.input.isRaw = true;
  };
  const pending = runInteractiveProvisioning({
    ...t,
    args: ["--execute-development"],
    provision: () => assert.fail(),
  });
  t.input.write(Buffer.from([ref, email, sample, sample, ""].join("\r")));
  const result = await pending;
  assert.equal(result.code, 2);
  assert.equal(result.connectionAttempted, false);
  assert.equal(t.input.listenerCount("data"), 0);
  t.input.destroy();
});

for (const [name, value, reason] of [
  ["correo", "invalid", "email_invalid"],
  ["mínimo", "placeholder", "password_too_short"],
  ["máximo", "x".repeat(129), "password_too_long"],
]) {
  test(`validación: diagnóstico específico de ${name}`, () => {
    const fn = name === "correo" ? parseProvisioningEmail : parseProvisioningPassword;
    assert.throws(
      () => fn(value),
      (e) => e.reason === reason && !e.message.includes(value),
    );
  });
}
test("validación: conserva mínimo Unicode y máximo UTF-16 de Better Auth", () => {
  const emoji = String.fromCodePoint(0x1f600);
  assert.throws(
    () => parseProvisioningPassword(emoji.repeat(8)),
    (e) => e.reason === "password_too_short",
  );
  assert.equal(parseProvisioningPassword(emoji.repeat(64)) === emoji.repeat(64), true);
  assert.throws(
    () => parseProvisioningPassword(emoji.repeat(65)),
    (e) => e.reason === "password_too_long",
  );
});
test("validación: no recorta ni normaliza la contraseña o su confirmación", () => {
  assert.equal(parseProvisioningPassword(" " + sample + " ") === " " + sample + " ", true);
  assert.throws(
    () => parseProvisioningConfirmation(sample + " ", sample),
    (e) => e.reason === "password_confirmation_mismatch",
  );
  assert.throws(
    () => parseProvisioningConfirmation(sample + "e\u0301", sample + "é"),
    (e) => e.reason === "password_confirmation_mismatch",
  );
});
test("CLI: valida correo antes de solicitar contraseña y permite corregirlo", async () => {
  const t = terminal();
  let received;
  const pending = runInteractiveProvisioning({
    ...t,
    args: ["--execute-development"],
    provision: async (c) => {
      received = c;
      return { code: 0 };
    },
  });
  t.input.write(Buffer.from(ref + "\r"));
  await tick();
  t.input.write(Buffer.from("invalid\r"));
  await tick();
  assert.equal(t.visible().includes("Correo con formato no válido"), true);
  assert.equal(t.visible().includes("Contraseña inicial"), false);
  t.input.write(Buffer.from(email + "\r"));
  await tick();
  t.input.write(Buffer.from(sample + "\r"));
  await tick();
  t.input.write(Buffer.from(sample + "\r"));
  assert.equal((await pending).code, 0);
  assert.equal(received.email === email, true);
  assert.equal(t.visible().includes(email), false);
  assert.equal(t.visible().includes(sample), false);
  t.input.destroy();
});
test("CLI: contraseña corta y confirmación diferente se corrigen sin llamar antes al ejecutor", async () => {
  const t = terminal();
  let calls = 0;
  const pending = runInteractiveProvisioning({
    ...t,
    args: ["--execute-development"],
    provision: async (c) => {
      calls++;
      assert.equal(c.password === sample, true);
      return { code: 0 };
    },
  });
  for (const value of [ref, email, "placeholder"]) {
    t.input.write(Buffer.from(value + "\r"));
    await tick();
  }
  assert.equal(calls, 0);
  assert.equal(t.visible().includes("al menos 15"), true);
  t.input.write(Buffer.from(sample + "\r"));
  await tick();
  t.input.write(Buffer.from("forbidden_value\r"));
  await tick();
  assert.equal(calls, 0);
  assert.equal(t.visible().includes("no coinciden"), true);
  t.input.write(Buffer.from(sample + "\r"));
  assert.equal((await pending).code, 0);
  assert.equal(calls, 1);
  t.input.destroy();
});
test("CLI: pegado completo de cuatro respuestas preserva todos los campos sin eco", async () => {
  const t = terminal();
  let received;
  const pending = runInteractiveProvisioning({
    ...t,
    args: ["--execute-development"],
    provision: async (c) => {
      received = c;
      return { code: 0 };
    },
  });
  t.input.write(
    Buffer.from("\u001b[200~" + [ref, email, sample, sample, ""].join("\r\n") + "\u001b[201~"),
  );
  assert.equal((await pending).code, 0);
  assert.equal(
    received.password === sample && received.confirmation === sample && received.email === email,
    true,
  );
  assert.equal(t.visible().includes(sample), false);
  t.input.destroy();
});
test("CLI: no reinterpreta contraseñas en cola como reintentos de un correo inválido", async () => {
  const t = terminal();
  const pending = runInteractiveProvisioning({
    ...t,
    args: ["--execute-development"],
    provision: () => assert.fail(),
  });
  t.input.write(Buffer.from([ref, "invalid", sample, sample, ""].join("\r")));
  const r = await pending;
  assert.equal(r.reason, "email_invalid");
  assert.equal(r.connectionAttempted, false);
  t.input.destroy();
});
test("CLI: máximo tres intentos locales y ninguna conexión ante entrada inválida", async () => {
  const t = terminal();
  const pending = runInteractiveProvisioning({
    ...t,
    args: ["--execute-development"],
    provision: () => assert.fail(),
  });
  t.input.write(Buffer.from(ref + "\r"));
  await tick();
  for (let i = 0; i < 3; i++) {
    t.input.write(Buffer.from("invalid\r"));
    await tick();
  }
  const r = await pending;
  assert.equal(r.reason, "email_invalid");
  assert.equal(r.connectionAttempted, false);
  assert.equal(r.connectionOpened, false);
  assert.equal(r.connectionClosed, null);
  t.input.destroy();
});
test("CLI: no ejecuta el aprovisionamiento si hay una quinta respuesta", async () => {
  const t = terminal();
  const pending = runInteractiveProvisioning({
    ...t,
    args: ["--execute-development"],
    provision: () => assert.fail(),
  });
  t.input.write(Buffer.from([ref, email, sample, sample, "extra", ""].join("\r")));
  const r = await pending;
  assert.equal(r.code, 2);
  assert.equal(r.connectionAttempted, false);
  t.input.destroy();
});
