import { spawnSync } from "node:child_process";
import { mkdtemp, mkdir, lstat, realpath, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import pg from "pg";

export const integrationSkip =
  process.platform !== "linux"
    ? "Prueba pendiente: el clúster privado usa sockets Unix de Linux"
    : !process.env.ZUMA_TEST_PG_BIN
      ? "Prueba pendiente: PostgreSQL no configurado; no se utiliza DATABASE_URL"
      : process.getuid?.() === 0
        ? "Prueba pendiente: initdb no se ejecuta como root"
        : false;

/** Solo crea un clúster nuevo; no acepta URLs, bases existentes ni un datadir externo. */
export async function startPostgresFixture() {
  if (integrationSkip) {
    throw new Error("Entorno de integración no disponible");
  }
  const configured = process.env.ZUMA_TEST_PG_BIN;
  if (!path.isAbsolute(configured)) {
    throw new Error("Se requieren binarios autorizados absolutos");
  }
  const bin = await realpath(configured);
  if ((await lstat(configured)).isSymbolicLink()) {
    throw new Error("Directorio simbólico no permitido");
  }
  for (const name of ["initdb", "pg_ctl", "postgres"]) {
    const file = path.join(bin, name);
    if (!(await lstat(file)).isFile() || (await realpath(file)) !== file) {
      throw new Error("Binario PostgreSQL no regular");
    }
  }
  const temporary = await realpath(os.tmpdir());
  const project = await realpath(
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.."),
  );
  const relative = path.relative(project, temporary);
  if (relative === "" || (!relative.startsWith(".." + path.sep) && !path.isAbsolute(relative))) {
    throw new Error("El temporal no puede estar dentro del proyecto");
  }
  const directory = await realpath(await mkdtemp(path.join(temporary, "zuma-catalog-pg-")));
  const data = path.join(directory, "data"),
    socket = path.join(directory, "socket");
  if (!/^[a-zA-Z0-9/_-]+$/.test(directory) || socket.length > 90) {
    await rm(directory, { recursive: true });
    throw new Error("Ruta temporal incompatible con socket privado");
  }
  await mkdir(socket, { mode: 0o700 });
  const env = { PATH: "/usr/bin:/bin", LANG: "C", LC_ALL: "C" };
  function command(name, args, allowed = [0]) {
    const output = spawnSync(path.join(bin, name), args, {
      env,
      shell: false,
      encoding: "utf8",
      timeout: 60000,
      maxBuffer: 1024 * 1024,
    });
    if (output.error || !allowed.includes(output.status)) {
      throw new Error(`Falló ${name}; diagnóstico original no publicado`);
    }
    return output.status;
  }
  let initialized = false,
    admin,
    pool,
    cleaned = false;
  async function cleanup() {
    if (cleaned) {
      return;
    }
    let closeFailed = false;
    if (pool) {
      try {
        await pool.end();
      } catch {
        closeFailed = true;
      } finally {
        pool = null;
      }
    }
    if (admin) {
      try {
        await admin.end();
      } catch {
        closeFailed = true;
      } finally {
        admin = null;
      }
    }
    if (initialized) {
      const status = command("pg_ctl", ["-D", data, "status"], [0, 3]);
      if (status === 0) {
        command("pg_ctl", ["-D", data, "-m", "immediate", "-w", "-t", "15", "stop"]);
      }
      command("pg_ctl", ["-D", data, "status"], [3]);
    }
    const actual = await realpath(directory),
      temporary = await realpath(os.tmpdir());
    if (
      path.dirname(actual) !== temporary ||
      !path.basename(actual).startsWith("zuma-catalog-pg-") ||
      (await lstat(directory)).isSymbolicLink()
    ) {
      throw new Error("Limpieza temporal bloqueada");
    }
    await rm(actual, { recursive: true, force: false });
    cleaned = true;
    if (closeFailed) {
      throw new Error("Fallo controlado al cerrar conexiones de ensayo");
    }
  }
  try {
    command("initdb", [
      "-D",
      data,
      "--username=zuma_migrator",
      "--auth-local=trust",
      "--auth-host=reject",
      "--no-locale",
      "--encoding=UTF8",
      "--no-instructions",
    ]);
    initialized = true;
    command("pg_ctl", [
      "-D",
      data,
      "-l",
      path.join(directory, "postgres.log"),
      "-o",
      `-c listen_addresses='' -c unix_socket_directories=${socket}`,
      "-w",
      "-t",
      "15",
      "start",
    ]);
    // Contraseña sintética en memoria para impedir fallback a .pgpass; autenticación por socket privado.
    const connection = {
      host: socket,
      port: 5432,
      user: "zuma_migrator",
      database: "postgres",
      password: () => "synthetic-local-only",
      ssl: false,
      connectionTimeoutMillis: 5000,
    };
    admin = new pg.Client(connection);
    await admin.connect();
    const purpose = await admin.query(
      "SELECT current_user AS role, current_setting('data_directory') AS directory, current_setting('listen_addresses') AS listen",
    );
    if (
      purpose.rows[0].role !== "zuma_migrator" ||
      purpose.rows[0].directory !== data ||
      purpose.rows[0].listen !== ""
    ) {
      throw new Error("No se pudo verificar el aislamiento");
    }
    const migration = await readFile(
      new URL("../../src/db/migrations/0001_catalog.sql", import.meta.url),
      "utf8",
    );
    await admin.query(migration);
    await admin.query("CREATE ROLE zuma_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT");
    await admin.query("GRANT USAGE ON SCHEMA zuma TO zuma_app");
    await admin.query("GRANT SELECT,INSERT,UPDATE ON ALL TABLES IN SCHEMA zuma TO zuma_app");
    pool = new pg.Pool({ ...connection, user: "zuma_app", max: 3, idleTimeoutMillis: 1000 });
    return {
      admin,
      pool,
      migration,
      cleanup,
      get cleaned() {
        return cleaned;
      },
    };
  } catch {
    await cleanup();
    throw new Error(
      "Preparación PostgreSQL aislado fallida; no se publican diagnósticos originales",
    );
  }
}
