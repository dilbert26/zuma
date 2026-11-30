import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execute, environment, disposeRuntime } from "../../scripts/security/scan-secrets.mjs";
import { commerceIntegrationSkip } from "./commerce-fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
test(
  "Flujo comercial completo: importado sintético, aprobación, compra y administración",
  { skip: commerceIntegrationSkip, timeout: 600000 },
  async (t) => {
    const directory = await mkdtemp(path.join(tmpdir(), "zuma-launch-web-"));
    try {
      const result = await execute(
        process.execPath,
        [
          "--conditions=react-server",
          "--test",
          "--test-reporter=tap",
          "--test-force-exit",
          "tests/integration/commercial-flow-worker.mjs",
        ],
        {
          cwd: root,
          env: {
            ...environment(directory),
            ZUMA_RUN_COMMERCE_INTEGRATION: "emdbwbiybqbotwdtlula",
            ZUMA_LAUNCH_WORK_DIRECTORY: directory,
          },
          timeoutMs: 540000,
          cap: 2097152,
          signal: t.signal,
        },
      );
      // La salida original queda solo en memoria. Nunca imprimir cuerpos HTTP,
      // cookies, datos de conexión ni los valores esperados/recibidos de asserts.
      const output = Buffer.concat([result.stdout, result.stderr]).toString("utf8");
      for (const line of output.split(/\r?\n/)) {
        if (
          /^\s*(?:# Subtest:|(?:not )?ok \d+|# (?:tests|pass|fail|cancelled|skipped|duration_ms) )/.test(
            line,
          )
        ) {
          t.diagnostic(line.trim());
        }
        if (line.includes("COMMERCIAL_FLOW_DIAGNOSTIC:")) {
          const diagnostic = line.slice(line.indexOf("COMMERCIAL_FLOW_DIAGNOSTIC:"));
          t.diagnostic(diagnostic);
        }
      }
      t.diagnostic(
        JSON.stringify({
          exitCode: result.status,
          failure: result.failure,
          resourcesRemoved: output.includes("commercial_flow_resources_removed"),
          phases: [...output.matchAll(/commercial_flow_failed:([a-z_]+)/g)].map((m) => m[1]),
          locations: [
            ...new Set(
              [...output.matchAll(/commercial-flow-worker\.mjs:(\d+):\d+/g)].map((m) =>
                Number(m[1]),
              ),
            ),
          ],
        }),
      );
      assert.equal(result.failure, null, "commercial_flow_incomplete");
      assert.equal(result.status, 0, "commercial_flow_failed");
      assert(output.includes("commercial_flow_resources_removed"), "cleanup_not_verified");
    } finally {
      await disposeRuntime();
      const resolved = await realpath(directory),
        temporary = await realpath(tmpdir()),
        relative = path.relative(temporary, resolved);
      assert(
        !relative.startsWith("..") &&
          !path.isAbsolute(relative) &&
          !relative.includes(path.sep) &&
          path.basename(resolved).startsWith("zuma-launch-web-"),
      );
      await rm(resolved, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  },
);
