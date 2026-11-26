import { spawn } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv } from "node:util";
import { readDevelopmentFile } from "../../src/lib/development-files.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);

/** No admite DATABASE_URL ni configuraciones administrativas. No conecta a PostgreSQL. */
export async function readAdminEnvironment(directory) {
  const values = parseEnv(await readDevelopmentFile(directory, ".env.zuma-admin.local", 16384));
  const keys = [
    "ZUMA_DEV_PROJECT_REF",
    "ZUMA_DEV_RUNTIME_URL",
    "ZUMA_DEV_AUTH_ORIGIN",
    "ZUMA_DEV_AUTH_SECRET",
  ];
  if (
    Object.keys(values).length !== keys.length ||
    keys.some((key) => !values[key]) ||
    Object.keys(values).some((key) => !keys.includes(key))
  ) {
    throw new Error();
  }
  const origin = new URL(values.ZUMA_DEV_AUTH_ORIGIN);
  if (
    origin.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(origin.hostname) ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    origin.username ||
    origin.password ||
    !origin.port ||
    !/^\d+$/.test(origin.port) ||
    Number(origin.port) < 1024
  ) {
    throw new Error();
  }
  if (values.ZUMA_DEV_PROJECT_REF !== "emdbwbiybqbotwdtlula") {
    throw new Error();
  }
  return { values, hostname: origin.hostname, port: origin.port || "80" };
}

async function main() {
  try {
    const metadata = JSON.parse(
      await readDevelopmentFile(root, "node_modules/better-auth/package.json", 65536),
    );
    if (process.env.VERCEL || metadata.version !== "1.7.28") {
      throw new Error();
    }
    const configuration = await readAdminEnvironment(root);
    const environment = { ...process.env };
    for (const key of Object.keys(environment)) {
      if (
        /^(?:DATABASE_URL|PG|ZUMA_DEV_|ZUMA_ADMIN_|BETTER_AUTH_|NEXT_PUBLIC_.*(?:SECRET|DATABASE)|NODE_OPTIONS)/.test(
          key,
        )
      ) {
        delete environment[key];
      }
    }
    Object.assign(environment, configuration.values, {
      ZUMA_ADMIN_ENABLED: "true",
      NODE_ENV: "development",
      NEXT_TELEMETRY_DISABLED: "1",
      NODE_OPTIONS: `--import=${pathToFileURL(path.join(root, "scripts/admin/development-bootstrap.mjs")).href}`,
    });
    const child = spawn(
      process.execPath,
      [
        require.resolve("next/dist/bin/next"),
        "dev",
        "--hostname",
        configuration.hostname,
        "--port",
        configuration.port,
      ],
      { cwd: root, env: environment, stdio: "inherit", shell: false },
    );
    child.once("error", () => {
      console.error("No se pudo iniciar la administración local");
      process.exitCode = 2;
    });
    child.once("exit", (code) => {
      process.exitCode = code ?? 2;
    });
  } catch {
    console.error(
      "Configuración local de administración no válida o ausente. Consulta docs/admin-desarrollo.md. No se abrió ninguna conexión",
    );
    process.exitCode = 2;
  }
}
if (import.meta.main) {
  await main();
}
