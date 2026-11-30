import { spawn } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseEnv, parseArgs } from "node:util";
import { readDevelopmentFile } from "../../src/lib/development-files.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);

export function localDevelopmentOrigin(value) {
  const origin = new URL(value);
  if (
    origin.protocol !== "http:" ||
    !["127.0.0.1", "localhost"].includes(origin.hostname) ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    origin.username ||
    origin.password ||
    !origin.port ||
    Number(origin.port) < 1024 ||
    value.replace(/\/$/, "") !== origin.origin
  ) {
    throw new Error("local_origin_invalid");
  }
  return { hostname: origin.hostname, port: origin.port };
}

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
  const origin = localDevelopmentOrigin(values.ZUMA_DEV_AUTH_ORIGIN);
  if (values.ZUMA_DEV_PROJECT_REF !== "emdbwbiybqbotwdtlula") {
    throw new Error();
  }
  return { values, hostname: origin.hostname, port: origin.port };
}

async function main() {
  try {
    const metadata = JSON.parse(
      await readDevelopmentFile(root, "node_modules/better-auth/package.json", 65536),
    );
    if (
      process.env.VERCEL ||
      metadata.version !== "1.7.28" ||
      (process.env.NODE_TLS_REJECT_UNAUTHORIZED !== undefined &&
        process.env.NODE_TLS_REJECT_UNAUTHORIZED !== "1")
    ) {
      throw new Error();
    }
    const configuration = await readAdminEnvironment(root);
    const { values: options } = parseArgs({
      options: {
        shop: { type: "boolean", default: false },
        mail: { type: "boolean", default: false },
        demo: { type: "boolean", default: false },
        origin: { type: "string" },
      },
      strict: true,
      allowPositionals: false,
    });
    if (options.origin) {
      const address = localDevelopmentOrigin(options.origin);
      configuration.values.ZUMA_DEV_AUTH_ORIGIN = options.origin.replace(/\/$/, "");
      configuration.hostname = address.hostname;
      configuration.port = address.port;
    }
    const environment = { ...process.env };
    for (const key of Object.keys(environment)) {
      if (
        /^(?:DATABASE_URL|PG|ZUMA_DEV_|ZUMA_DEMO_|ZUMA_ADMIN_|ZUMA_PRODUCTION_|ZUMA_MAIL_|ZUMA_ENVIRONMENT|ZUMA_SEARCH_INDEXING|ZUMA_SHOP_|BETTER_AUTH_|NEXT_PUBLIC_.*(?:SECRET|DATABASE)|NODE_OPTIONS)/i.test(
          key,
        )
      ) {
        delete environment[key];
      }
    }
    Object.assign(environment, configuration.values, {
      ZUMA_ADMIN_ENABLED: "true",
      ZUMA_ENVIRONMENT: "development",
      ZUMA_SHOP_ENABLED: options.shop ? "true" : "false",
      ZUMA_MAIL_ENABLED: options.mail ? "true" : "false",
      ZUMA_DEMO_CHECKOUT: options.demo && options.shop ? "true" : "false",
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
