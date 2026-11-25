import { readFile, lstat, open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { emitKeypressEvents } from "node:readline";
import pg from "pg";
import {
  provisionAdministrator,
  provisioningConnectionConfig,
} from "../../src/services/auth/provision-administrator.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const projectRef = "emdbwbiybqbotwdtlula";

/** Sin eco, historial, argumentos secretos ni fallback a entrada redirigida. */
export function readHiddenLine(input, output, prompt, maximum = 256, timeoutMs = 120000) {
  return new Promise((resolve, reject) => {
    if (!input.isTTY || !output.isTTY || typeof input.setRawMode !== "function") {
      reject(new Error("interactive_terminal_required"));
      return;
    }
    const wasRaw = input.isRaw === true;
    const wasPaused = input.isPaused();
    let value = "";
    let settled = false;
    const timer = setTimeout(() => finish(false), timeoutMs);
    function finish(success) {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      input.removeListener("keypress", keypress);
      input.removeListener("end", cancel);
      input.removeListener("error", cancel);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.removeListener(signal, cancel);
      }
      try {
        input.setRawMode(wasRaw);
        if (wasPaused) {
          input.pause();
        }
        output.write("\n");
      } catch {
        success = false;
      }
      const result = value;
      value = "";
      if (success) {
        resolve(result);
      } else {
        reject(new Error("interactive_input_cancelled"));
      }
    }
    function cancel() {
      finish(false);
    }
    function keypress(text, key = {}) {
      if ((key.ctrl && ["c", "d"].includes(key.name)) || key.name === "escape") {
        finish(false);
      } else if (key.name === "return" || key.name === "enter") {
        finish(true);
      } else if (key.name === "backspace") {
        value = Array.from(value).slice(0, -1).join("");
      } else if (typeof text === "string" && text && !key.ctrl && !key.meta) {
        if (/[\x00-\x1f\x7f]/.test(text) || value.length + text.length > maximum) {
          finish(false);
        } else {
          value += text;
        }
      }
    }
    try {
      output.write(prompt);
      emitKeypressEvents(input);
      input.on("keypress", keypress);
      input.once("end", cancel);
      input.once("error", cancel);
      for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
        process.once(signal, cancel);
      }
      input.setRawMode(true);
      input.resume();
    } catch {
      finish(false);
    }
  });
}

/** Inyectable solo para ensayos locales; la CLI real fija el lector y el cliente pg. */
export async function runInteractiveProvisioning({ args, input, output, provision }) {
  if (args.length !== 1 || args[0] !== "--execute-development") {
    return { code: 2, reason: "explicit_execution_required" };
  }
  let credentials;
  try {
    const confirmation = await readHiddenLine(
      input,
      output,
      `Destino exclusivo: ${projectRef}. Escriba la referencia para confirmar (sin eco): `,
    );
    if (confirmation !== projectRef) {
      return { code: 2, reason: "destination_confirmation_failed" };
    }
    const email = await readHiddenLine(input, output, "Correo del administrador (sin eco): ");
    const password = await readHiddenLine(input, output, "Contraseña inicial (sin eco): ", 128);
    const repeated = await readHiddenLine(input, output, "Repita la contraseña (sin eco): ", 128);
    credentials = { email, password, confirmation: repeated };
    return await provision(credentials);
  } catch {
    return { code: 2, reason: "private_provisioning_failed" };
  } finally {
    credentials = undefined;
  }
}

async function privateFile(relative, maximum) {
  const file = path.join(root, relative);
  // Rutas fijas; rechazar enlaces también en los componentes relativos intermedios.
  let current = root;
  for (const component of relative.split("/")) {
    current = path.join(current, component);
    if ((await lstat(current)).isSymbolicLink()) {
      throw new Error("private_file_unverified");
    }
  }
  const initial = await lstat(file, { bigint: true });
  if (!initial.isFile() || initial.size > BigInt(maximum) || (await realpath(file)) !== file) {
    throw new Error("private_file_unverified");
  }
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.dev !== initial.dev || before.ino !== initial.ino) {
      throw new Error("private_file_unverified");
    }
    const buffer = Buffer.alloc(maximum + 1);
    let length = 0;
    while (length < buffer.length) {
      const read = await handle.read(buffer, length, buffer.length - length, null);
      if (!read.bytesRead) {
        break;
      }
      length += read.bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    const atPath = await lstat(file, { bigint: true });
    if (
      length > maximum ||
      BigInt(length) !== before.size ||
      [after, atPath].some(
        (s) =>
          !s.isFile() ||
          s.isSymbolicLink() ||
          s.dev !== before.dev ||
          s.ino !== before.ino ||
          s.size !== before.size ||
          s.mtimeNs !== before.mtimeNs ||
          s.ctimeNs !== before.ctimeNs,
      ) ||
      (await realpath(file)) !== file
    ) {
      throw new Error("private_file_changed");
    }
    return buffer.subarray(0, length).toString("utf8");
  } finally {
    await handle.close();
  }
}

async function executeProvisioning(credentials) {
  const metadata = JSON.parse(
    await readFile(path.join(root, "node_modules/better-auth/package.json"), "utf8"),
  );
  if (metadata.version !== "1.7.28") {
    return { code: 2, reason: "better_auth_version_incompatible" };
  }
  const environment = parseEnv(await privateFile(".env.zuma-development.local", 16384));
  if (
    path.resolve(root, environment.ZUMA_DEV_CA_FILE || "") !==
    path.join(root, ".secrets", "zuma-development-ca.crt")
  ) {
    return { code: 2, reason: "development_ca_path_invalid" };
  }
  const configuration = {
    projectRef,
    connectionUrl: environment.ZUMA_DEV_ADMIN_URL,
    ca: await privateFile(".secrets/zuma-development-ca.crt", 65536),
  };
  // Validar antes de construir un cliente; nunca consultar DATABASE_URL ni el runtime.
  provisioningConnectionConfig(configuration);
  return provisionAdministrator(configuration, credentials, (options) => {
    const client = new pg.Client(options);
    let connectionFailed = false;
    client.on("error", () => {
      connectionFailed = true;
    });
    return {
      connect: () => client.connect(),
      end: () => client.end(),
      query: (text, values) => {
        if (connectionFailed) {
          throw new Error("connection_unavailable");
        }
        return client.query(text, values);
      },
      transport: () => {
        const parameters = client.connectionParameters;
        const stream = client.connection.stream;
        return {
          host: parameters.host,
          port: parameters.port,
          user: parameters.user,
          database: parameters.database,
          encrypted: stream.encrypted === true,
          authorized: stream.authorized === true,
          protocol: stream.getProtocol?.() ?? null,
        };
      },
    };
  });
}

// Resolver rutas equivalentes/enlaces para evitar omitir silenciosamente la CLI.
if (
  process.argv[1] &&
  (await realpath(process.argv[1])) === (await realpath(fileURLToPath(import.meta.url)))
) {
  const result = await runInteractiveProvisioning({
    args: process.argv.slice(2),
    input: process.stdin,
    output: process.stdout,
    provision: executeProvisioning,
  });
  process.stdout.write(JSON.stringify(result) + "\n");
  process.exitCode = result.code;
}
