import assert from "node:assert/strict";
import { cp, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { execute, environment, disposeRuntime } from "../../scripts/security/scan-secrets.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const require = createRequire(import.meta.url);
const slot = Symbol.for("zuma.isolated.launch.acceptance");

/** Solo la copia temporal recibe dos adaptadores de dependencias. Nunca se publica. */
export async function launchWebFixture(fixture, storage, catalog) {
  assert(/^zuma_acceptance_[a-f0-9]{32}$/.test(fixture.namespace));
  const directory = process.env.ZUMA_LAUNCH_WORK_DIRECTORY;
  assert(directory && path.dirname(directory) === tmpdir());
  assert(path.basename(directory).startsWith("zuma-launch-web-"));
  const project = path.join(directory, "app");
  await mkdir(project);
  let app, server;
  let stage = "copy";
  const previous = {};
  for (const name of [
    "ZUMA_SHOP_ENABLED",
    "ZUMA_ENVIRONMENT",
    "ZUMA_DEV_AUTH_SECRET",
    "NODE_ENV",
    "VERCEL",
  ]) {
    previous[name] = process.env[name];
  }
  async function close() {
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    if (app) {
      let timer;
      await Promise.race([
        app.close(),
        new Promise((resolve) => {
          timer = setTimeout(resolve, 5000);
        }),
      ]);
      clearTimeout(timer);
    }
    delete globalThis[slot];
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
    await disposeRuntime();
    assert.equal(path.dirname(directory), tmpdir());
    assert(path.basename(directory).startsWith("zuma-launch-web-"));
    // El padre elimina la copia tras salir este proceso: Windows mantiene los
    // módulos nativos de sharp cargados hasta entonces. No se publica el adaptador.
  }
  try {
    for (const name of [
      "src",
      "public",
      "data",
      "package.json",
      "tsconfig.json",
      "next.config.ts",
    ]) {
      await cp(path.join(root, name), path.join(project, name), { recursive: true });
    }
    if (process.platform === "win32") {
      const copied = await execute(
        path.join(process.env.SystemRoot, "System32", "Robocopy.exe"),
        [
          path.join(root, "node_modules"),
          path.join(project, "node_modules"),
          "/E",
          "/XJ",
          "/R:0",
          "/W:0",
          "/NFL",
          "/NDL",
          "/NJH",
          "/NJS",
          "/NP",
        ],
        { cwd: directory, env: environment(directory), timeoutMs: 120000, cap: 65536 },
      );
      assert(!copied.failure && copied.status >= 0 && copied.status < 8, "dependency_copy_failed");
    } else {
      await cp(path.join(root, "node_modules"), path.join(project, "node_modules"), {
        recursive: true,
      });
    }
    await writeFile(
      path.join(project, "src/lib/administration-runtime.ts"),
      `
import "server-only";
import type { getDevelopmentAdmin } from "./development-admin";
import type { AdministrationAccess } from "../types/administration";
type Runtime = Awaited<ReturnType<typeof getDevelopmentAdmin>>;
function isolated() {
  const state = (globalThis as Record<symbol, unknown>)[Symbol.for("zuma.isolated.launch.acceptance")] as { runtime: Runtime; access: (headers: Headers) => AdministrationAccess } | undefined;
  if (!state) throw new Error("isolated_runtime_missing");
  return state;
}
export function administrationEnabled() { return true; }
export async function getAdministrationRuntime() { return isolated().runtime; }
export function administrationAccess(_runtime: unknown, headers: Headers) { return isolated().access(headers); }
`,
    );
    await writeFile(
      path.join(project, "src/lib/product-storage.ts"),
      `
import "server-only";
export interface ProductStorage {
  upload(key: string, data: Buffer): Promise<void>;
  verify(key: string, sha256: string, bytes: number): Promise<void>;
  verifyIfPresent(key: string, sha256: string, bytes: number): Promise<boolean>;
  remove(key: string): Promise<void>;
}
export async function loadProductStorage(_root?: string) {
  const state = (globalThis as Record<symbol, unknown>)[Symbol.for("zuma.isolated.launch.acceptance")] as { storage: ProductStorage } | undefined;
  if (!state) throw new Error("isolated_storage_missing");
  return state.storage;
}
`,
    );
    stage = "build";
    const built = await execute(
      process.execPath,
      [path.join(project, "node_modules/next/dist/bin/next"), "build"],
      {
        cwd: project,
        env: { ...environment(directory), ZUMA_SHOP_ENABLED: "true", NEXT_TELEMETRY_DISABLED: "1" },
        timeoutMs: 180000,
        cap: 4194304,
      },
    );
    assert.equal(built.failure, null, "acceptance_build_incomplete");
    if (built.status !== 0) {
      const text = Buffer.concat([built.stdout, built.stderr]).toString("utf8");
      console.error(
        JSON.stringify({ stage, code: built.status, diagnostic: text.split(/\r?\n/).slice(-16) }),
      );
    }
    assert.equal(built.status, 0, "acceptance_build_failed");
    globalThis[slot] = {
      runtime: {
        pool: fixture.pool,
        auth: fixture.auth,
        origin: fixture.origin,
        catalog,
        photosEnabled: true,
        creationEnabled: true,
        commerceEnabled: true,
        controlsEnabled: true,
        communicationsEnabled: true,
        securityEvents: fixture.securityEvents,
        notifications: null,
        recoveryEnabled: false,
      },
      access: fixture.access,
      storage,
    };
    process.env.ZUMA_SHOP_ENABLED = "true";
    process.env.ZUMA_ENVIRONMENT = "development";
    process.env.ZUMA_DEV_AUTH_SECRET = randomBytes(48).toString("base64url");
    process.env.NODE_ENV = "production";
    process.env.VERCEL = "1";
    stage = "server_prepare";
    const next = require("next");
    app = next({
      dev: false,
      dir: project,
      hostname: "127.0.0.1",
      port: Number(new URL(fixture.origin).port),
      quiet: true,
    });
    await app.prepare();
    const handle = app.getRequestHandler();
    server = createServer((req, res) => {
      // Emula el ingreso confiable de Vercel únicamente en este servidor local.
      // El cliente no puede elegir la IP usada para limitar solicitudes.
      req.headers["x-vercel-forwarded-for"] = req.socket.remoteAddress;
      void handle(req, res);
    });
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(Number(new URL(fixture.origin).port), "127.0.0.1", resolve);
    });
    return { close, project, directory };
  } catch (error) {
    console.error(
      JSON.stringify({
        stage,
        categories: [
          "react-server",
          "react-dom",
          "not supported",
          "module",
          "acceptance_build",
        ].filter((v) => String(error?.message).includes(v)),
      }),
    );
    await close();
    throw error;
  }
}
