import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, cp, mkdir, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "node:net";
import { setTimeout as pause } from "node:timers/promises";
import { createRequire } from "node:module";
import { execute, environment, disposeRuntime } from "../../scripts/security/scan-secrets.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const commerceRoutes = [
  "/admin/inventario",
  "/admin/inventario/10000000-0000-4000-8000-000000000001",
  "/admin/pedidos",
  "/admin/pedidos/10000000-0000-4000-8000-000000000001",
  "/admin/clientes",
  "/admin/promociones",
  "/admin/privacidad",
  "/admin/seguridad",
  "/admin/configuracion",
  "/admin/politicas",
  "/admin/politicas/10000000-0000-4000-8000-000000000001",
];
const projectRequire = createRequire(import.meta.url);
const { computeCacheBustingSearchParam } = projectRequire(
  "next/dist/shared/lib/router/utils/cache-busting-search-param.js",
);
let directory, running, base, finished, workbench, validationFile;
const controller = new AbortController();
function http(url, options = {}) {
  return globalThis.fetch(url, {
    ...options,
    signal: options.signal ?? AbortSignal.timeout(15000),
  });
}

// No son pruebas de login con PostgreSQL: bloquean archivos privados y toda conexión pg.
before(async () => {
  directory = await realpath(await mkdtemp(path.join(tmpdir(), "zuma-admin-http-tests-")));
  workbench = path.join(directory, "project");
  await mkdir(workbench);
  for (const entry of ["src", "public", "package.json", "tsconfig.json", "next.config.ts"]) {
    await cp(path.join(root, entry), path.join(workbench, entry), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  // Control intencionalmente incorrecto, solo en la copia de ensayo. Prueba que la
  // validación sigue activa y detecta el patrón que motivó esta regresión.
  const control = path.join(workbench, "src", "app", "navigation-control");
  await mkdir(control);
  await writeFile(
    path.join(control, "layout.tsx"),
    'import { Suspense } from "react"; export default function Layout({ children }: { children: React.ReactNode }) { return <Suspense fallback={<p>Control de prueba</p>}>{children}</Suspense>; }',
  );
  await writeFile(
    path.join(control, "page.tsx"),
    'import { connection } from "next/server"; export default async function Page() { await connection(); return <p>Control sintético</p>; }',
  );
  // Adaptador de ensayo: usa el manejador real sin inicializar el runtime remoto.
  // Toda dependencia posterior a la validación debe permanecer sin invocarse.
  const originControl = path.join(workbench, "src", "app", "origin-control");
  await mkdir(originControl);
  await writeFile(
    path.join(originControl, "route.ts"),
    `import { handleAdministrativeAuth } from "../../services/auth/http";
const forbidden = async () => { throw new Error("Dependencia prohibida en formulario vacío"); };
export async function POST(request: Request) {
  return handleAdministrativeAuth(request, "sign-in/email", {
    origin: process.env.ZUMA_TEST_HTTP_ORIGIN!, handler: forbidden,
    access: () => ({ readSession: forbidden, readBinding: forbidden }),
    revoke: forbidden, sessionExists: forbidden,
  });
}`,
  );
  if (process.platform === "win32") {
    const copied = await execute(
      path.join(process.env.SystemRoot, "System32", "Robocopy.exe"),
      [
        path.join(root, "node_modules"),
        path.join(workbench, "node_modules"),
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
      { cwd: root, env: environment(directory), timeoutMs: 120000, cap: 65536 },
    );
    assert.ok(
      !copied.failure && copied.status >= 0 && copied.status < 8,
      "No se pudieron copiar dependencias instaladas",
    );
  } else {
    await cp(path.join(root, "node_modules"), path.join(workbench, "node_modules"), {
      recursive: true,
      verbatimSymlinks: true,
    });
  }
  const guard = path.join(directory, "guard.mjs");
  validationFile = path.join(directory, "validation-events.jsonl");
  await writeFile(
    guard,
    `
import { createRequire, syncBuiltinESMExports } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const require = createRequire(path.join(process.cwd(), "package.json"));
const recordFile = ${JSON.stringify(validationFile)};
const append = fs.appendFileSync.bind(fs);
for (const method of ["log", "error"]) {
  const original = console[method].bind(console);
  console[method] = (...args) => {
    for (const arg of args) {
      const message = typeof arg?.message === "string" ? arg.message : typeof arg === "string" ? arg : "";
      const marker = /^<VALIDATION_MESSAGE>(.*)<\\/VALIDATION_MESSAGE>$/.exec(message);
      if (marker) {
        const event = JSON.parse(marker[1]);
        append(recordFile, JSON.stringify({ type: event.type, requestId: event.requestId, route: new URL(event.url, "http://localhost").pathname }) + "\\n");
      }
      if (/Next.js encountered (?:uncached|runtime|URL) data during|An unexpected error occurred during validation/.test(message)) {
        append(recordFile, JSON.stringify({ type: "blocking_diagnostic", route: /^Route "([^"]+)":/.exec(message)?.[1] ?? null }) + "\\n");
      }
    }
    original(...args);
  };
}
const pg = require("pg");
pg.Client.prototype.connect = function () { throw new Error("PostgreSQL bloqueado en prueba HTTP"); };
const filename = require.resolve("@next/env");
const original = require("@next/env");
require.cache[filename].exports = { ...original, loadEnvConfig: () => ({ combinedEnv: { ...process.env }, parsedEnv: {}, loadedEnvFiles: [] }) };
function forbidden(value) {
  if (value instanceof URL) value = fileURLToPath(value);
  if (typeof value !== "string") return false;
  const relative = path.relative(process.cwd(), path.resolve(value)).replaceAll("\\\\", "/");
  return /^(?:\\.env[^/]*|\\.secrets(?:\\/|$)|certs(?:\\/|$)|\\.npmrc$)/.test(relative);
}
for (const method of ["readFileSync", "openSync", "statSync", "lstatSync"]) {
  const original = fs[method]; fs[method] = function (file, ...args) { if (forbidden(file)) throw Object.assign(new Error("Archivo privado bloqueado"), { code: "ENOENT" }); return original.call(this, file, ...args); };
}
for (const method of ["readFile", "open", "stat", "lstat"]) {
  const original = fs.promises[method]; fs.promises[method] = async function (file, ...args) { if (forbidden(file)) throw Object.assign(new Error("Archivo privado bloqueado"), { code: "ENOENT" }); return original.call(this, file, ...args); };
}
syncBuiltinESMExports();
`,
  );
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once("error", reject);
    listener.listen(0, "127.0.0.1", resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  base = `http://127.0.0.1:${port}`;
  running = execute(
    process.execPath,
    [
      path.join(workbench, "node_modules", "next", "dist", "bin", "next"),
      "dev",
      "--hostname",
      "127.0.0.1",
      "--port",
      String(port),
    ],
    {
      cwd: workbench,
      env: {
        ...environment(directory),
        NODE_ENV: "development",
        ZUMA_ADMIN_ENABLED: "true",
        ZUMA_TEST_HTTP_ORIGIN: base,
        NEXT_TELEMETRY_DISABLED: "1",
        __NEXT_TEST_MODE: "1",
        NEXT_TEST_LOG_VALIDATION: "1",
        NODE_OPTIONS: `--import=${pathToFileURL(guard).href}`,
      },
      signal: controller.signal,
      timeoutMs: 120000,
      cap: 2 * 1024 * 1024,
    },
  ).then((result) => {
    finished = result;
    return result;
  });
  const start = Date.now();
  while (Date.now() - start < 60000) {
    if (finished) {
      const diagnostic = Buffer.concat([finished.stdout, finished.stderr]).toString("utf8");
      const categories = [
        "lock",
        "EADDRINUSE",
        "EPERM",
        "MODULE_NOT_FOUND",
        "ENOENT",
        "Cannot find",
        "Error",
        "TypeError",
      ].filter((value) => diagnostic.includes(value));
      throw new Error(
        "Servidor no iniciado: " +
          JSON.stringify({ status: finished.status, failure: finished.failure, categories }),
      );
    }
    try {
      const response = await http(base + "/admin/login", { signal: AbortSignal.timeout(5000) });
      if (response.ok) {
        return;
      }
    } catch {
      /* Esperar inicio, sin publicar los logs del servidor. */
    }
    await pause(200);
  }
  throw new Error("No se inició el servidor de prueba aislado");
});

after(async () => {
  try {
    controller.abort();
    const result = running ? await running : null;
    if (result) {
      assert.ok(
        !["cleanup_error", "cleanup_timeout"].includes(result.failure),
        "No se confirmó la limpieza del árbol de procesos",
      );
    }
    if (base) {
      await assert.rejects(
        http(base, { signal: AbortSignal.timeout(1000) }),
        "El servidor no debe sobrevivir a la cancelación",
      );
    }
  } finally {
    await disposeRuntime();
    if (directory) {
      await rm(directory, { recursive: true, force: true });
    }
  }
});

test("Next HTTP: login local sin registro, con contraseña privada y sin datos internos", async () => {
  const response = await http(base + "/admin/login");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.ok(html.includes('type="password"') && html.includes('autoComplete="current-password"'));
  assert.ok(!html.includes("ZUMA_DEV_RUNTIME_URL") && !html.includes("acquisitionCostCents"));
  assert.ok(html.includes("Sin registro público"));
  assert.match(html, /<form[^>]*method="post"/);
  assert.match(html, /<input[^>]*type="password"[^>]*disabled=""/);
});
test("Next HTTP: páginas administrativas sin sesión no entregan formularios ni costos", async () => {
  for (const route of [
    ...commerceRoutes,
    "/admin",
    "/admin/productos/nuevo",
    "/admin/clasificaciones",
    "/admin/productos/10000000-0000-4000-8000-000000000001",
  ]) {
    const response = await http(base + route, { redirect: "manual" });
    const html = await response.text();
    assert.ok(
      response.headers.get("location")?.includes("/admin/login") ||
        (html.includes("NEXT_REDIRECT") && html.includes("/admin/login")),
    );
    assert.ok(!html.includes('name="imageUrl"') && !html.includes('name="v0.cost"'));
  }
});
test("Next HTTP: endpoints no autorizados bloqueados sin configuración ni conexiones", async () => {
  for (const operation of ["sign-up/email", "reset-password", "update-user", "get-session"]) {
    const response = await http(`${base}/api/auth/${operation}`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: "{}",
    });
    assert.equal(response.status, 404);
  }
  const response = await http(base + "/api/admin/catalog", {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: "{}",
  });
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store, private");
  const result = await response.json();
  assert.ok(!JSON.stringify(result).includes("postgres"));
});
test("Next HTTP: catálogo sin configuración no se sustituye por productos ficticios", async () => {
  const response = await http(base + "/desarrollo/catalogo");
  const html = await response.text();
  assert.ok(!html.includes("Rosa de seda") && !html.includes("Luz de ámbar"));
});
test("Next HTTP: operaciones comerciales fallan cerradas sin configuración ni cookies", async () => {
  for (const route of [
    "/api/shop/checkout",
    "/api/shop/receipt",
    "/api/shop/accept-revision",
    "/api/shop/privacy-request",
    "/api/admin/commerce/order",
    "/api/admin/commerce/inventory",
    "/api/admin/commerce/payment-confirmation",
    "/api/admin/commerce/configuration",
    "/api/admin/commerce/promotion",
    "/api/admin/commerce/order-revision",
    "/api/admin/commerce/revision-acceptance",
    "/api/admin/commerce/privacy-resolution",
    "/api/admin/commerce/privacy-recording",
    "/api/admin/commerce/notification-retry",
  ]) {
    const response = await http(base + route, {
      method: "POST",
      headers: { origin: base, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.getSetCookie().length, 0);
    const report = await response.json();
    assert.deepEqual(Object.keys(report), ["error"]);
    assert(!JSON.stringify(report).includes("postgres"));
  }
});
test("Next HTTP: demostración pública conserva sus muestras independientes", async () => {
  const response = await http(base + "/catalogo");
  const html = await response.text();
  assert.equal(response.status, 200);
  assert.ok(html.includes("Rosa de seda") && html.includes("Colección de demostración"));
});
test("Next HTTP: recuperación sin proveedor permanece cerrada y no ofrece campos privados", async () => {
  const response = await http(base + "/admin/recuperar"),
    html = await response.text();
  assert.equal(response.status, 200);
  assert.ok(html.includes("recuperación por correo no está disponible"));
  assert.ok(!html.includes('name="password"') && !html.includes('name="email"'));
  assert.equal(response.headers.getSetCookie().length, 0);
});

test("Next HTTP: Origin numérico legítimo llega a validación del formulario, sin motor ni sesiones", async () => {
  const response = await http(base + "/origin-control", {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: "{}",
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Revisa el correo y la contraseña" });
  assert.equal(response.headers.getSetCookie().length, 0);
});

test("Next HTTP: alias, puertos, esquemas y encabezados falsificados no autorizan acceso", async () => {
  const current = new URL(base);
  for (const headers of [
    { origin: "https://attacker.example.invalid" },
    { origin: `http://localhost:${current.port}` },
    { origin: "http://127.0.0.1:1" },
    { origin: base.replace("http:", "https:") },
    { origin: "null" },
    { origin: `${base}, http://localhost:${current.port}` },
    { origin: base, "sec-fetch-site": "cross-site" },
    {
      origin: "https://attacker.example.invalid",
      "x-forwarded-host": current.host,
      "x-forwarded-proto": "http",
    },
  ]) {
    const response = await http(base + "/origin-control", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: "{}",
    });
    assert.equal(response.status, 403);
    assert.equal(response.headers.getSetCookie().length, 0);
  }
});

test("Next HTTP: galería sin runtime privado bloquea sin emitir cookies ni subir archivos", async () => {
  const route = base + "/api/admin/products/10000000-0000-4000-8000-000000000001/photos";
  for (const method of ["GET", "POST", "PATCH", "DELETE"]) {
    const response = await http(route, {
      method,
      headers: {
        origin: base,
        "content-type": method === "POST" ? "image/png" : "application/json",
      },
      ...(method === "GET" ? {} : { body: method === "POST" ? "synthetic-not-an-image" : "{}" }),
    });
    assert.equal(response.status, 503);
    assert.equal(response.headers.getSetCookie().length, 0);
    assert.deepEqual(await response.json(), {
      error: "Administración de desarrollo no disponible",
    });
  }
});

async function validationEvents() {
  try {
    return (await readFile(validationFile, "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch (error) {
    if (error.code === "ENOENT") {
      return [];
    }
    throw error;
  }
}

async function validateRoute(route) {
  const before = (await validationEvents()).length;
  const response = await http(base + route);
  await response.text();
  const start = Date.now();
  while (Date.now() - start < 15000) {
    const events = (await validationEvents()).slice(before);
    if (events.some((event) => event.type === "validation_end" && event.route === route)) {
      return;
    }
    await pause(50);
  }
  assert.fail(`Next debe completar su validación real de ${route}`);
}

async function flightRequest(route, headers) {
  // Protocolo de la versión instalada, sin eludir la validación _rsc de Next.js.
  const value = await computeCacheBustingSearchParam(
    headers["Next-Router-Prefetch"],
    headers["Next-Router-Segment-Prefetch"],
    headers["Next-Router-State-Tree"],
    headers["Next-Url"],
  );
  const url = new URL(route, base);
  url.searchParams.set("_rsc", value);
  return http(url, { headers, redirect: "manual" });
}

test("Next: el control negativo conserva la detección del patrón original", async () => {
  await validateRoute("/navigation-control");
  const events = await validationEvents();
  assert.ok(
    events.some(
      (event) => event.type === "blocking_diagnostic" && event.route === "/navigation-control",
    ),
  );
});

test("Next RSC: navegar entre segmentos del panel conserva la autorización", async () => {
  const tree = [
    "",
    { children: ["admin", { children: ["login", { children: ["__PAGE__", {}] }] }] },
  ];
  for (const route of [
    ...commerceRoutes,
    "/admin",
    "/admin/clasificaciones",
    "/admin/productos/nuevo",
    "/admin/productos/10000000-0000-4000-8000-000000000001",
  ]) {
    const response = await flightRequest(route, {
      RSC: "1",
      "Next-Router-State-Tree": encodeURIComponent(JSON.stringify(tree)),
    });
    const flight = await response.text();
    assert.equal(response.status, 200);
    assert.ok(response.headers.get("content-type")?.includes("text/x-component"));
    assert.ok(flight.includes("NEXT_REDIRECT") && flight.includes("/admin/login"));
    assert.ok(!flight.includes('"name":"v0.cost"') && !flight.includes('"name":"imageUrl"'));
  }
});

test("Next prefetch: el shell ofrece una espera estática sin adelantar contenido privado", async () => {
  for (const route of ["/admin/login", "/admin", "/admin/productos/nuevo", ...commerceRoutes]) {
    const response = await flightRequest(route, {
      RSC: "1",
      "Next-Router-Prefetch": "1",
      "Next-Router-Segment-Prefetch": "/_full",
    });
    const shell = await response.text();
    assert.equal(response.status, 200);
    assert.ok(shell.includes("data-route-loading"), `Falta espera estática en ${route}`);
    assert.ok(!shell.includes('"name":"v0.cost"') && !shell.includes('"name":"imageUrl"'));
  }
});

test("Next: valida las navegaciones administrativas reales sin diagnósticos de Suspense", async () => {
  for (const route of [
    ...commerceRoutes,
    "/admin/login",
    "/admin",
    "/admin/clasificaciones",
    "/admin/productos/nuevo",
    "/admin/productos/10000000-0000-4000-8000-000000000001",
  ]) {
    await validateRoute(route);
  }
  const errors = (await validationEvents()).filter(
    (event) => event.type === "blocking_diagnostic" && event.route !== "/navigation-control",
  );
  assert.equal(
    errors.length,
    0,
    "No debe haber lecturas dinámicas fuera de un límite de navegación",
  );
});
