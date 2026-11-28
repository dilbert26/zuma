import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execute, environment, disposeRuntime } from "../../scripts/security/scan-secrets.mjs";
import { commerceIntegrationSkip } from "./commerce-fixture.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
test(
  "Aceptación integral de lanzamiento con proceso y recursos aislados",
  {
    skip:
      commerceIntegrationSkip ||
      (process.platform !== "win32" ? "Requiere Chrome en Windows" : false),
    timeout: 540000,
  },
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
          "tests/integration/launch-web-worker.mjs",
        ],
        {
          cwd: root,
          env: {
            ...environment(directory),
            ZUMA_RUN_COMMERCE_INTEGRATION: "emdbwbiybqbotwdtlula",
            ZUMA_LAUNCH_WORK_DIRECTORY: directory,
          },
          timeoutMs: 480000,
          cap: 2097152,
          signal: t.signal,
        },
      );
      const text = Buffer.concat([result.stdout, result.stderr]).toString("utf8");
      const summary = text
        .split(/\r?\n/)
        .filter((line) =>
          /^# (?:tests|pass|fail|cancelled|skipped|duration_ms) [\d.]+$/.test(line),
        );
      t.diagnostic(
        JSON.stringify({
          exitCode: result.status,
          failure: result.failure,
          summary,
          remoteResourcesRemoved: text.includes("launch_owned_remote_resources_removed"),
        }),
      );
      const browserDiagnostic = text
        .split(/\r?\n/)
        .find((line) => line.includes("LAUNCH_BROWSER_DIAGNOSTIC:"));
      if (browserDiagnostic) {
        t.diagnostic(
          browserDiagnostic.slice(browserDiagnostic.indexOf("LAUNCH_BROWSER_DIAGNOSTIC:")),
        );
      }
      t.diagnostic(
        JSON.stringify({
          conditions: [...text.matchAll(/browser_condition_not_met:([a-z_]+)/g)].map((m) => m[1]),
          locations: [
            ...new Set(
              [...text.matchAll(/launch-web-worker\.mjs:(\d+):\d+/g)].map((m) => Number(m[1])),
            ),
          ],
        }),
      );
      assert.equal(result.failure, null, "launch_process_incomplete");
      assert.equal(result.status, 0, "launch_acceptance_failed");
      assert(text.includes("launch_owned_remote_resources_removed"), "launch_cleanup_not_verified");
    } finally {
      await disposeRuntime();
      assert.equal(path.dirname(directory), tmpdir());
      assert(path.basename(directory).startsWith("zuma-launch-web-"));
      await rm(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
  },
);
