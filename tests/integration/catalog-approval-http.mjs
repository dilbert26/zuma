import assert from "node:assert/strict";
import { mkdtemp, cp, mkdir, writeFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { setTimeout as pause } from "node:timers/promises";
import { configuration } from "../../scripts/catalog/development-target.mjs";
import { execute, environment, disposeRuntime } from "../../scripts/security/scan-secrets.mjs";
import { decodeApprovalCsv } from "../../src/services/catalog/approval-sheet.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const adapter = `import "server-only";
import {readFileSync} from "node:fs";
import {TLSSocket} from "node:tls";
import {Pool} from "pg";
import {betterAuth} from "better-auth";
import {buildAdministrativeAuthOptions} from "./auth";
import {CatalogRepository} from "../repositories/catalog";
import {readAdministratorBinding} from "../repositories/administration";
import {withClient} from "../repositories/database";
import {DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER} from "../config/development-schema";
import {installDestinationGuard} from "../../tests/integration/destination-guard.mjs";
const c=JSON.parse(readFileSync(process.env.ZUMA_APPROVAL_HTTP_FILE!,"utf8"));
if(!/^zuma_acceptance_[a-f0-9]{32}$/.test(c.namespace)||c.projectRef!=="emdbwbiybqbotwdtlula"||process.env.VERCEL)throw new Error("test_target_invalid");
const globalState=globalThis as typeof globalThis & {__approvalHttp?:ReturnType<typeof build>};
function build(){
 const pool=new Pool({...c.runtime,options:"-c search_path="+c.namespace+" -c statement_timeout=15000 -c lock_timeout=3000",max:3,application_name:"zuma_approval_http_acceptance"});
 pool.on("error",()=>{});
 pool.on("connect",client=>installDestinationGuard(client,async query=>{
  const stream=(client as unknown as {connection:{stream:TLSSocket}}).connection.stream;
  if(!(stream instanceof TLSSocket)||!stream.authorized||stream.getProtocol()!=="TLSv1.3")throw new Error("test_tls_invalid");
  const r=(await query("SELECT current_database() AS database,current_user AS role,current_schema() AS schema,obj_description('zuma'::regnamespace,'pg_namespace') AS marker,s.ssl,s.version FROM pg_stat_ssl s WHERE s.pid=pg_backend_pid()")).rows[0];
  if(r.database!=="postgres"||r.role!=="zuma_app"||r.schema!==c.namespace||r.marker!==DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER||!r.ssl||r.version!=="TLSv1.3")throw new Error("test_identity_invalid");
 }));
 const mapped={connect:async()=>{const client=await pool.connect();return {query:(sql:string,values?:unknown[])=>client.query(sql.replace(/\\bzuma\\./g,c.namespace+"."),values),release:(discard?:boolean)=>client.release(discard)};}};
 const auth=betterAuth(buildAdministrativeAuthOptions({origin:c.origin,signingKey:c.signingKey},pool,true));
 return {pool:mapped,auth,origin:c.origin,catalog:new CatalogRepository(mapped,undefined,true),photosEnabled:false,creationEnabled:false,commerceEnabled:!!c.demo,controlsEnabled:!!c.demo,communicationsEnabled:false,recoveryEnabled:false,securityEvents:null};
}
export const administrationEnabled=()=>true;
export async function getAdministrationRuntime(){return globalState.__approvalHttp ??= build();}
export function administrationAccess(runtime:Awaited<ReturnType<typeof getAdministrationRuntime>>,headers:Headers){return {readSession:()=>runtime.auth.api.getSession({headers,query:{disableCookieCache:true}}),readBinding:(id:string)=>withClient(runtime.pool,client=>readAdministratorBinding(client,id))};}
`;
async function restrict(directory) {
  if (process.platform !== "win32") {
    return;
  }
  execFileSync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "$ErrorActionPreference='Stop';$target=[Environment]::GetEnvironmentVariable('ZUMA_APPROVAL_PRIVATE_DIRECTORY');$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;& icacls.exe $target /inheritance:r /grant:r ('*'+$sid+':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' /Q | Out-Null;if($LASTEXITCODE -ne 0){throw 'acl_failed'};foreach($ace in (Get-Acl -LiteralPath $target).Access){if($ace.AccessControlType -eq 'Allow' -and $ace.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value -notin @($sid,'S-1-5-18')){throw 'acl_not_private'}}",
    ],
    {
      env: { ...process.env, ZUMA_APPROVAL_PRIVATE_DIRECTORY: directory },
      stdio: "ignore",
      windowsHide: true,
      timeout: 10000,
    },
  );
}
export async function catalogApprovalHttpAcceptance(fixture, createSource, t, options = {}) {
  const directory = await realpath(await mkdtemp(path.join(tmpdir(), "zuma-approval-http-"))),
    app = path.join(directory, "app");
  let running,
    finished,
    base,
    controller = new AbortController();
  try {
    await restrict(directory);
    await mkdir(app);
    for (const entry of [
      "src",
      "public",
      "data",
      "package.json",
      "tsconfig.json",
      "next.config.ts",
    ]) {
      await cp(path.join(root, entry), path.join(app, entry), {
        recursive: true,
        verbatimSymlinks: true,
      });
    }
    await mkdir(path.join(app, "tests/integration"), { recursive: true });
    for (const file of ["destination-guard.mjs", "remote-target.mjs"]) {
      await cp(
        path.join(root, "tests/integration", file),
        path.join(app, "tests/integration", file),
      );
    }
    const copied = await execute(
      process.platform === "win32"
        ? path.join(process.env.SystemRoot, "System32", "Robocopy.exe")
        : "cp",
      process.platform === "win32"
        ? [
            path.join(root, "node_modules"),
            path.join(app, "node_modules"),
            "/E",
            "/XJ",
            "/COPY:DAT",
            "/R:0",
            "/W:0",
            "/NFL",
            "/NDL",
            "/NJH",
            "/NJS",
            "/NP",
          ]
        : ["-R", path.join(root, "node_modules"), path.join(app, "node_modules")],
      { cwd: root, env: environment(directory), timeoutMs: 180000, cap: 65536 },
    );
    assert(
      copied.failure === null && copied.status <= (process.platform === "win32" ? 7 : 0),
      "dependency_copy_failed",
    );
    const listener = createServer();
    await new Promise((resolve, reject) => {
      listener.once("error", reject);
      listener.listen(0, "127.0.0.1", resolve);
    });
    const port = listener.address().port;
    await new Promise((resolve) => listener.close(resolve));
    base = `http://127.0.0.1:${port}`;
    const runtime = await configuration(false),
      signingKey = randomBytes(48).toString("base64url"),
      privateFile = path.join(directory, "runtime-private.json");
    await writeFile(
      privateFile,
      JSON.stringify({
        runtime,
        signingKey,
        origin: base,
        namespace: fixture.namespace,
        projectRef: "emdbwbiybqbotwdtlula",
        demo: !!options.interact,
      }),
      { mode: 0o600, flag: "wx" },
    );
    await writeFile(path.join(app, "src/lib/administration-runtime.ts"), adapter);
    const bootstrap = path.join(directory, "bootstrap.mjs");
    await cp(path.join(root, "scripts/admin/development-bootstrap.mjs"), bootstrap);
    running = execute(
      process.execPath,
      [
        path.join(app, "node_modules/next/dist/bin/next"),
        "dev",
        "--hostname",
        "127.0.0.1",
        "--port",
        String(port),
      ],
      {
        cwd: app,
        env: {
          ...environment(directory),
          NODE_ENV: "development",
          NEXT_TELEMETRY_DISABLED: "1",
          ZUMA_APPROVAL_HTTP_FILE: privateFile,
          ...(options.interact
            ? {
                ZUMA_SHOP_ENABLED: "true",
                ZUMA_ENVIRONMENT: "development",
                ZUMA_DEV_PROJECT_REF: "emdbwbiybqbotwdtlula",
                ZUMA_DEV_AUTH_ORIGIN: base,
                ZUMA_DEV_AUTH_SECRET: signingKey,
                ZUMA_DEMO_CHECKOUT: "true",
              }
            : {}),
          NODE_OPTIONS: `--import=${pathToFileURL(bootstrap).href}`,
        },
        signal: controller.signal,
        timeoutMs: options.interact ? 900000 : 240000,
        cap: 2097152,
      },
    ).then((result) => {
      finished = result;
      return result;
    });
    const http = (url, options = {}) =>
      fetch(base + url, { ...options, signal: AbortSignal.timeout(60000), redirect: "manual" });
    let ready = false;
    for (let attempt = 0; attempt < 120; attempt++) {
      assert(!finished, "synthetic_http_server_ended");
      try {
        const response = await fetch(base + "/admin/login", { signal: AbortSignal.timeout(2000) });
        if (response.status === 200) {
          ready = true;
          break;
        }
      } catch {
        /* Inicio frío de Next, sin registrar salidas del servidor. */
      }
      await pause(500);
    }
    assert(ready, "synthetic_http_server_not_ready");
    if (options.interact) {
      await options.interact(base);
      return;
    }
    const headers = { origin: base, host: new URL(base).host, "content-type": "application/json" };
    const credentials = fixture.syntheticLogin();
    let cookie;
    await t.test("HTTP Next real: rutas privadas y registro público bloqueados", async () => {
      const response = await http("/admin/importados"),
        html = await response.text();
      assert(
        response.headers.get("location")?.includes("/admin/login") ||
          (response.status === 200 &&
            html.includes("NEXT_REDIRECT") &&
            html.includes("/admin/login")),
        "private_page_did_not_redirect",
      );
      assert(!html.includes("PRUEBA AISLADA"), "private_data_exposed_without_session");
      assert.equal((await http("/api/admin/importados?photo=all")).status, 401);
      assert.equal(
        (await http("/api/auth/sign-up/email", { method: "POST", headers, body: "{}" })).status,
        404,
      );
    });
    await t.test(
      "HTTP Next y Better Auth: inicio sintético sin credenciales del propietario",
      async () => {
        const response = await http("/api/auth/sign-in/email", {
          method: "POST",
          headers,
          body: JSON.stringify(credentials),
        });
        assert.equal(response.status, 200, "synthetic_http_login_failed");
        cookie = response.headers
          .getSetCookie()
          .map((c) => c.split(";")[0])
          .join("; ");
        assert(cookie, "synthetic_cookie_missing");
      },
    );
    const row = await createSource(),
      filter = `photo=missing&brand=esika&q=${row.code}`;
    await t.test(
      "pantalla autenticada, navegación y filtros por marca, código y fotografía",
      async () => {
        const response = await http("/admin/importados?" + filter, { headers: { cookie } });
        assert.equal(response.status, 200);
        const html = await response.text();
        assert(html.includes("Revisar importados"));
        assert(html.includes(row.code));
        assert(html.includes("Atributos, componentes y precios históricos"));
        for (const secret of [runtime.password, signingKey, credentials.password]) {
          assert(!html.includes(secret), "secret_exposed_in_html");
        }
        const list = await http("/api/admin/importados?" + filter, { headers: { cookie } });
        assert.equal(list.status, 200);
        const result = await list.json();
        assert.equal(result.total, 1);
        assert.equal(result.items[0].code, row.code);
        assert.equal(result.approvalEnabled, true);
        const empty = await http("/api/admin/importados?photo=all&brand=cyzone", {
          headers: { cookie },
        });
        assert.equal((await empty.json()).total, 0);
      },
    );
    let rows;
    await t.test(
      "descarga e importación CSV reales: vista previa, importes explícitos y sin guardar",
      async () => {
        const response = await http("/api/admin/importados/hoja?" + filter, {
          headers: { cookie },
        });
        assert.equal(response.status, 200);
        assert.match(response.headers.get("cache-control"), /no-store/);
        const matrix = decodeApprovalCsv(await response.text());
        assert.equal(matrix.length, 2);
        assert.equal(matrix[1][9], "");
        assert.equal(matrix[1][10], "");
        assert.equal(matrix[1][12], "");
        Object.assign(matrix[1], {
          0: "SI",
          9: "100.00",
          10: "20.00",
          11: "stock",
          12: "3",
          13: "SI",
          14: "NO",
          15: "NO",
          16: "NO",
        });
        const { encodeApprovalCsv } = await import("../../src/services/catalog/approval-sheet.ts");
        const parsed = await http("/api/admin/importados/hoja", {
          method: "POST",
          headers: { ...headers, cookie },
          body: JSON.stringify({ text: encodeApprovalCsv(matrix) }),
        });
        assert.equal(parsed.status, 200);
        const result = await parsed.json();
        assert.equal(result.errors.length, 0);
        rows = result.rows;
        const preview = await http("/api/admin/importados?action=preview", {
          method: "POST",
          headers: { ...headers, cookie },
          body: JSON.stringify({ rows }),
        });
        assert.equal(preview.status, 200);
        assert.equal((await preview.json()).rows[0].regularPriceCents, "10000");
        assert.equal(
          (
            await fixture.adminQuery(
              "SELECT count(*)::int AS count FROM zuma.catalog_commercial_approvals WHERE source_id=$1",
              [row.id],
            )
          ).rows[0].count,
          0,
        );
      },
    );
    await t.test(
      "HTTP rechaza CSRF, archivos inválidos y datos sin aprobación; errores redactados",
      async () => {
        for (const altered of [
          { ...headers, origin: "https://external.invalid", cookie },
          { ...headers, origin: base.replace("http:", "https:"), cookie },
        ]) {
          assert.equal(
            (
              await http("/api/admin/importados?action=approve", {
                method: "POST",
                headers: altered,
                body: JSON.stringify({ rows }),
              })
            ).status,
            403,
          );
        }
        assert.equal(
          (
            await http("/api/admin/importados?action=preview", {
              method: "POST",
              headers: { ...headers, cookie },
              body: JSON.stringify({ rows: [{ ...rows[0], identityConfirmed: false }] }),
            })
          ).status,
          400,
        );
        assert.equal(
          (
            await http("/api/admin/importados/hoja", {
              method: "POST",
              headers: { ...headers, cookie },
              body: JSON.stringify({ text: '"archivo incompleto' }),
            })
          ).status,
          400,
        );
      },
    );
    await t.test(
      "HTTP aprobación confirmada y reintento idempotente mantienen el producto sintético en borrador",
      async () => {
        for (const expected of ["approved", "reused"]) {
          const response = await http("/api/admin/importados?action=approve", {
            method: "POST",
            headers: { ...headers, cookie },
            body: JSON.stringify({ rows }),
          });
          assert.equal(response.status, 200);
          assert.equal((await response.json()).rows[0].state, expected);
        }
        const result = await (
          await http("/api/admin/importados?" + filter + "&state=approved", { headers: { cookie } })
        ).json();
        assert.equal(result.total, 1);
        assert.equal(result.items[0].approved, true);
        assert.equal(result.items[0].status, "draft");
        assert(!JSON.stringify(result).includes("acquisitionCostCents"));
      },
    );
    await t.test(
      "HTTP cierre de sesión elimina realmente la sesión y vuelve a proteger la pantalla",
      async () => {
        assert.equal(
          (
            await http("/api/auth/sign-out", {
              method: "POST",
              headers: { ...headers, cookie },
              body: "{}",
            })
          ).status,
          200,
        );
        assert.equal(
          (await http("/api/admin/importados?photo=all", { headers: { cookie } })).status,
          401,
        );
        assert.equal(
          (await fixture.adminQuery("SELECT count(*)::int AS count FROM zuma.admin_auth_session"))
            .rows[0].count,
          0,
        );
      },
    );
  } finally {
    controller.abort();
    if (running) {
      const result = await running;
      assert(
        !["cleanup_error", "cleanup_timeout"].includes(result.failure),
        "synthetic_http_cleanup_failed",
      );
    }
    await disposeRuntime();
    const resolved = await realpath(directory),
      temporary = await realpath(tmpdir()),
      relative = path.relative(temporary, resolved);
    assert(
      !relative.startsWith("..") &&
        !path.isAbsolute(relative) &&
        !relative.includes(path.sep) &&
        path.basename(resolved).startsWith("zuma-approval-http-"),
    );
    await rm(resolved, { recursive: true, force: true });
    if (base) {
      await assert.rejects(
        () => fetch(base, { signal: AbortSignal.timeout(1000) }),
        "synthetic_http_server_still_running",
      );
    }
  }
}
