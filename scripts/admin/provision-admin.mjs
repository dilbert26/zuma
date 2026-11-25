import { readFile, lstat, open, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import pg from "pg";
import {
  provisionAdministrator,
  provisioningConnectionConfig,
  parseProvisioningEmail,
  parseProvisioningPassword,
  parseProvisioningConfirmation,
  ProvisioningError,
} from "../../src/services/auth/provision-administrator.ts";
import { createPrivateInput, PrivateInputError } from "./private-input.mjs";
export { readHiddenLine, createPrivateInput } from "./private-input.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const projectRef = "emdbwbiybqbotwdtlula";
const messages = Object.freeze({
  email_invalid: "Correo con formato no válido.",
  password_too_short: "La contraseña debe tener al menos 15 puntos de código Unicode.",
  password_too_long:
    "La contraseña supera el máximo de 128 unidades UTF-16 admitido por Better Auth.",
  password_confirmation_mismatch:
    "Las contraseñas no coinciden. Repita la confirmación o cancele con Ctrl+C.",
  credentials_invalid: "Los datos de entrada no tienen el formato requerido.",
  input_too_long: "La entrada supera el límite admitido.",
  input_paste_shortcut_unsupported:
    "El terminal no entregó texto con Ctrl+V. Use su opción de pegar; la herramienta no consulta el portapapeles.",
  input_control_unsupported: "La entrada contiene un carácter de control no admitido.",
  input_key_unsupported: "Tecla o secuencia no compatible. Operación cancelada.",
  input_paste_invalid: "Secuencia de pegado incompleta o no válida.",
  input_buffer_limit: "Se superó el límite de entrada pendiente. Operación cancelada.",
  input_unexpected_remainder:
    "Hay entrada adicional después de la confirmación. Operación cancelada.",
  input_encoding_or_terminal_error:
    "La codificación o el terminal no permiten verificar la entrada.",
  input_cancelled: "Operación cancelada.",
  input_timed_out: "Se agotó el tiempo de entrada. Operación cancelada.",
  input_ended: "Se cerró la entrada. Operación cancelada.",
  input_terminal_error: "No se pudo controlar el terminal privado.",
  interactive_terminal_required: "Se requiere una terminal interactiva sin redirecciones.",
  input_already_consumed: "Otra lectura ya utiliza esta entrada. Operación cancelada.",
  configuration_invalid: "La configuración privada de desarrollo no es válida.",
});
const recoverable = new Set([
  "email_invalid",
  "password_too_short",
  "password_too_long",
  "password_confirmation_mismatch",
  "input_too_long",
  "input_paste_shortcut_unsupported",
  "input_control_unsupported",
]);

/** Solo se repite la entrada local, como máximo tres veces; nunca una escritura. */
export async function runInteractiveProvisioning({ args, input, output, provision }) {
  if (args.length !== 1 || args[0] !== "--execute-development") {
    return {
      code: 2,
      reason: "explicit_execution_required",
      connectionAttempted: false,
      connectionOpened: false,
      connectionClosed: null,
    };
  }
  let reader,
    credentials,
    provisionInvoked = false;
  try {
    reader = createPrivateInput(input, output);
    async function field(prompt, validate, maximum = 256, overflowReason = "input_too_long") {
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          return validate(await reader.readLine(prompt, maximum, 120000, overflowReason));
        } catch (error) {
          const known = error instanceof PrivateInputError || error instanceof ProvisioningError;
          if (!known || !recoverable.has(error.reason)) {
            throw error;
          }
          output.write(messages[error.reason] + "\n");
          // No reinterpretar como reintento datos ya pegados para otras preguntas.
          if (attempt === 2 || reader.hasBufferedInput()) {
            throw error;
          }
        }
      }
      throw new PrivateInputError("input_cancelled");
    }
    const confirmation = await reader.readLine(
      "Destino exclusivo: " + projectRef + ". Escriba la referencia para confirmar (sin eco): ",
    );
    if (confirmation !== projectRef) {
      return {
        code: 2,
        reason: "destination_confirmation_failed",
        connectionAttempted: false,
        connectionOpened: false,
        connectionClosed: null,
      };
    }
    const email = await field("Correo del administrador (sin eco): ", parseProvisioningEmail);
    const password = await field(
      "Contraseña inicial (sin eco; mínimo 15 puntos Unicode): ",
      parseProvisioningPassword,
      128,
      "password_too_long",
    );
    const repeated = await field(
      "Repita la contraseña (sin eco): ",
      (value) => parseProvisioningConfirmation(value, password),
      128,
      "password_too_long",
    );
    await new Promise((resolve) => setImmediate(resolve));
    reader.assertComplete();
    // Restaurar el terminal antes de cualquier conexión; fallar si no es posible.
    reader.close();
    credentials = { email, password, confirmation: repeated };
    provisionInvoked = true;
    return await provision(credentials);
  } catch (error) {
    const known = error instanceof PrivateInputError || error instanceof ProvisioningError;
    const reason =
      known && Object.hasOwn(messages, error.reason) ? error.reason : "private_provisioning_failed";
    output.write((messages[reason] || "Aprovisionamiento bloqueado.") + "\n");
    return {
      code: 2,
      reason,
      connectionAttempted: provisionInvoked ? null : false,
      connectionOpened: provisionInvoked ? null : false,
      connectionClosed: null,
    };
  } finally {
    credentials = undefined;
    reader?.close();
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
