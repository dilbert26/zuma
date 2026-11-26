import { randomBytes } from "node:crypto";
import { open, lstat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { spawnSync } from "node:child_process";
import { readDevelopmentFile } from "../../src/lib/development-files.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));

/** Preparación offline solicitada por el propietario; nunca lee la URL administrativa. */
export async function configureDevelopment(directory, host) {
  const projectRef = "emdbwbiybqbotwdtlula";
  if (
    typeof host !== "string" ||
    !(host === `db.${projectRef}.supabase.co` || /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(host))
  ) {
    throw new Error();
  }
  const ignored = spawnSync(
    "git",
    ["check-ignore", "--no-index", "-q", "--", ".env.zuma-admin.local"],
    { cwd: directory, stdio: "ignore", shell: false, timeout: 5000 },
  );
  if (ignored.status !== 0 || ignored.error) {
    throw new Error();
  }
  const ca = await lstat(path.join(directory, ".secrets", "zuma-development-ca.crt"));
  if (!ca.isFile() || ca.isSymbolicLink()) {
    throw new Error();
  }
  const runtime = parseEnv(
    await readDevelopmentFile(directory, ".env.zuma-development.runtime.local", 16384),
  );
  const password = runtime.ZUMA_DEV_RUNTIME_PASSWORD;
  if (typeof password !== "string" || !password || /[\x00-\x1f\x7f]/.test(password)) {
    throw new Error();
  }
  const url = new URL(`postgresql://${host}:5432/postgres`);
  Object.assign(url, {
    username: host.startsWith("db.") ? "zuma_app" : `zuma_app.${projectRef}`,
    password,
  });
  const values = {
    ZUMA_DEV_PROJECT_REF: projectRef,
    ZUMA_DEV_RUNTIME_URL: url.href,
    ZUMA_DEV_AUTH_ORIGIN: "http://127.0.0.1:3000",
    ZUMA_DEV_AUTH_SECRET: randomBytes(48).toString("base64url"),
  };
  const file = await open(path.join(directory, ".env.zuma-admin.local"), "wx", 0o600);
  try {
    await file.writeFile(
      Object.entries(values)
        .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
        .join("\n") + "\n",
      "utf8",
    );
  } finally {
    await file.close();
  }
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 3 || process.env.VERCEL) {
      throw new Error();
    }
    await configureDevelopment(root, process.argv[2]);
    console.log(
      "Configuración local privada creada. No se abrió ninguna conexión ni se cambió ninguna contraseña. Ejecuta npm run dev:admin",
    );
  } catch {
    console.error(
      "No se pudo preparar la configuración. Comprueba el host oficial de desarrollo, el archivo runtime existente y que no exista ya .env.zuma-admin.local. No se imprimen valores privados",
    );
    process.exitCode = 2;
  }
}
