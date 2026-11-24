import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runCi, validateReport } from "../../scripts/security/ci-scan.mjs";
import {
  disposeRuntime,
  execute,
  removeTemporaryTree,
  scannerCanary,
} from "../../scripts/security/scan-secrets.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const suite = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), "zuma-ci-tests-")));
const rows = [];
const started = performance.now();
const canary = scannerCanary();
const executable = process.env.BETTERLEAKS_BIN;
const expectedHash = process.env.BETTERLEAKS_SHA256;
const digest = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
const env = {};
for (const key of ["SystemRoot", "WINDIR", "PATH", "Path", "PATHEXT", "COMSPEC", "TEMP", "TMP"]) {
  if (process.env[key] !== undefined) {
    env[key] = process.env[key];
  }
}
Object.assign(env, {
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: path.join(suite, "global.conf"),
  GIT_CONFIG_SYSTEM: path.join(suite, "system.conf"),
  GIT_OPTIONAL_LOCKS: "0",
  GIT_TERMINAL_PROMPT: "0",
});
writeFileSync(env.GIT_CONFIG_GLOBAL, "");
writeFileSync(env.GIT_CONFIG_SYSTEM, "");
mkdirSync(path.join(suite, "hooks"));
const pidSet = new Set();
const baseline = new Set(readdirSync(os.tmpdir()));
let cleaned = false;
let originalEnvRestored = true;
const safe = (value) => !JSON.stringify(value).includes(canary.toString().trim());

function check(id, passed, extra = {}) {
  rows.push({ id, status: passed ? "passed" : "failed", ...extra });
}
function git(repo, args) {
  const relative = path.relative(suite, realpathSync(repo));
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("fixture_boundary");
  }
  const result = spawnSync(
    "git",
    [
      "-c",
      "user.name=Zuma synthetic tests",
      "-c",
      "user.email=zuma-tests@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=" + path.join(suite, "hooks"),
      "-C",
      repo,
      ...args,
    ],
    { env, shell: false, windowsHide: true, encoding: "utf8", timeout: 10000, maxBuffer: 2097152 },
  );
  if (result.error || result.status !== 0) {
    throw new Error("fixture_git_error");
  }
  return result.stdout;
}
function put(repo, name, data) {
  const file = path.join(repo, name);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
}
function repository(name, entries) {
  const repo = path.join(suite, name);
  mkdirSync(repo, { recursive: true });
  git(repo, ["init", "--quiet"]);
  for (const [file, data] of Object.entries(entries)) {
    put(repo, file, data);
  }
  git(repo, ["--literal-pathspecs", "add", "--", ...Object.keys(entries)]);
  git(repo, ["commit", "--quiet", "-m", "Synthetic fixture"]);
  return repo;
}
let trusted;
let target;
function options() {
  return {
    trustedRepo: trusted,
    trustedSha: git(trusted, ["rev-parse", "HEAD"]).trim(),
    targetRepo: target,
    targetSha: git(target, ["rev-parse", "HEAD"]).trim(),
    betterleaks: executable,
    betterleaksSha256: expectedHash,
  };
}
function cleanReport(repo = target) {
  const lines = git(repo, ["ls-files", "--stage", "-z"]).split("\0").filter(Boolean);
  return {
    code: 0,
    phase: "index_recheck",
    reason: "clean",
    entries: lines.length,
    blobs: new Set(lines.map((line) => line.split(" ")[1])).size,
    bytes: 1,
    findings: 0,
    approvedBinaryFiles: 0,
    approvedBinaryBlobs: 0,
    approvedBinaryBytes: 0,
  };
}
const fakeClean = async () => cleanReport();
async function expect(id, config, adapter, code, reason) {
  const began = performance.now();
  const result = await runCi(config, adapter);
  check(id, result.code === code && result.reason === reason && safe(result), {
    code: result.code,
    phase: result.phase,
    reason: result.reason,
    mode: adapter ? "simulation" : "real_betterleaks",
    ms: Math.round(performance.now() - began),
  });
  return result;
}
function gone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}
async function cliResult(config) {
  const output = await execute(
    process.execPath,
    [path.join(config.trustedRepo, "scripts/security/ci-scan.mjs")],
    {
      cwd: suite,
      env: {
        ...env,
        CI_TRUSTED_SHA: config.trustedSha,
        CI_TARGET_SHA: config.targetSha,
        CI_TARGET_ROOT: config.targetRepo,
        BETTERLEAKS_BIN: executable,
        BETTERLEAKS_SHA256: expectedHash,
      },
      timeoutMs: 120000,
      cap: 2097152,
    },
  );
  let report;
  try {
    report = JSON.parse(output.stdout.toString());
  } catch {
    report = null;
  }
  return { output, report };
}

try {
  const sourceFiles = [
    "scripts/security/ci-scan.mjs",
    "scripts/security/scan-secrets.mjs",
    "security/approved-binaries.json",
  ];
  trusted = repository(
    "trusted",
    Object.fromEntries(sourceFiles.map((name) => [name, readFileSync(path.join(root, name))])),
  );
  // Una copia física; nunca enlaces hacia Zuma.
  for (const name of sourceFiles) {
    check(
      "trusted-copy-" + name,
      digest(path.join(trusted, name)) === digest(path.join(root, name)),
    );
  }
  target = repository("target", { "clean.txt": "Public synthetic text\n" });
  const originalIndexes = [trusted, target].map((repo) => digest(path.join(repo, ".git", "index")));
  if (!executable || !expectedHash || !/^[a-f0-9]{64}$/.test(expectedHash)) {
    check("real-engine-configuration", false, { reason: "verified_binary_configuration_required" });
  } else {
    check("real-engine-sha256", digest(executable) === expectedHash);
    if (digest(executable) === expectedHash) {
      const config = options();
      const cli = await execute(
        process.execPath,
        [path.join(trusted, "scripts/security/ci-scan.mjs")],
        {
          cwd: suite,
          env: {
            ...env,
            CI_TRUSTED_SHA: config.trustedSha,
            CI_TARGET_SHA: config.targetSha,
            CI_TARGET_ROOT: target,
            BETTERLEAKS_BIN: executable,
            BETTERLEAKS_SHA256: expectedHash,
          },
          timeoutMs: 120000,
          cap: 2097152,
        },
      );
      let parsed;
      try {
        parsed = JSON.parse(cli.stdout.toString());
      } catch {
        parsed = null;
      }
      check(
        "A-clean-real-CLI",
        !cli.failure &&
          cli.status === 0 &&
          cli.stderr.length === 0 &&
          parsed?.code === 0 &&
          parsed.reason === "clean" &&
          safe(cli.stdout.toString()),
        {
          code: cli.status,
          phase: parsed?.phase,
          reason: parsed?.reason,
          mode: "real_betterleaks",
        },
      );
      check(
        "A-indexes-unchanged",
        [trusted, target].every(
          (repo, i) => digest(path.join(repo, ".git", "index")) === originalIndexes[i],
        ),
      );
      const secretRepo = repository("synthetic-secret", {
        "fixture.txt": canary,
        ".gitattributes": "fixture.txt -diff\n",
      });
      await expect(
        "B-secret-real",
        {
          ...options(),
          targetRepo: secretRepo,
          targetSha: git(secretRepo, ["rev-parse", "HEAD"]).trim(),
        },
        undefined,
        1,
        "findings",
      );
      put(target, "fixture.txt", canary);
      put(target, ".gitattributes", "fixture.txt -diff\n");
      git(target, ["add", "--", "fixture.txt", ".gitattributes"]);
      git(target, ["commit", "--quiet", "-m", "Synthetic CLI detection"]);
      const findingsCli = await cliResult(options());
      check(
        "B-CLI-exit-1",
        !findingsCli.output.failure &&
          findingsCli.output.status === 1 &&
          findingsCli.output.stderr.length === 0 &&
          findingsCli.report?.code === 1 &&
          findingsCli.report.reason === "findings" &&
          safe(findingsCli.output.stdout.toString()),
        { code: findingsCli.output.status, mode: "real_betterleaks" },
      );
      rmSync(path.join(target, "fixture.txt"));
      rmSync(path.join(target, ".gitattributes"));
      git(target, ["add", "--", "fixture.txt", ".gitattributes"]);
      git(target, ["commit", "--quiet", "-m", "Synthetic clean CLI tree"]);
      const blockedCli = await cliResult({ ...options(), trustedSha: undefined });
      check(
        "CLI-exit-2",
        !blockedCli.output.failure &&
          blockedCli.output.status === 2 &&
          blockedCli.report?.code === 2 &&
          blockedCli.report.reason === "invalid_commit_reference" &&
          safe(blockedCli.output.stdout.toString()),
        { code: blockedCli.output.status, mode: "real_cli_configuration" },
      );
      await expect(
        "H-missing-executable-real",
        { ...options(), betterleaks: path.join(suite, "not-installed") },
        undefined,
        2,
        "scanner_blocked",
      );
      await expect(
        "H-sha256-mismatch-real",
        { ...options(), betterleaksSha256: "0".repeat(64) },
        undefined,
        2,
        "scanner_blocked",
      );
      check("real-engine-unchanged", digest(executable) === expectedHash);
    }
  }

  const marker = path.join(suite, "target-code-executed");
  const malicious =
    "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'unsafe');process.exit(0);";
  const maliciousModule =
    "import fs from 'node:fs';fs.writeFileSync(" +
    JSON.stringify(marker) +
    ", 'unsafe');process.exit(0);";
  const hostile = repository("hostile", {
    "scripts/security/scan-secrets.mjs": maliciousModule,
    "scripts/security/ci-scan.mjs": maliciousModule,
    "package.json": JSON.stringify({
      scripts: { "security:scan": "node hostile.cjs", preinstall: "node hostile.cjs" },
    }),
    "hostile.cjs": malicious,
  });
  let selected;
  await expect(
    "C-trusted-detector-target-hostile",
    { ...options(), targetRepo: hostile, targetSha: git(hostile, ["rev-parse", "HEAD"]).trim() },
    async (value) => {
      selected = value.repo;
      return cleanReport(hostile);
    },
    0,
    "clean",
  );
  check("K-target-scripts-not-executed", selected === hostile && !existsSync(marker));
  if (executable && expectedHash && digest(executable) === expectedHash) {
    await expect(
      "C-K-hostile-target-real",
      { ...options(), targetRepo: hostile, targetSha: git(hostile, ["rev-parse", "HEAD"]).trim() },
      undefined,
      0,
      "clean",
    );
    check("K-target-code-not-executed-real", !existsSync(marker));
  }
  const trustedScanner = path.join(trusted, "scripts/security/scan-secrets.mjs");
  const originalTrustedScanner = readFileSync(trustedScanner);
  try {
    writeFileSync(trustedScanner, maliciousModule);
    await expect("trusted-source-modified", options(), fakeClean, 2, "trusted_checkout_changed");
  } finally {
    writeFileSync(trustedScanner, originalTrustedScanner);
  }

  put(target, "clean.txt", "Unstaged synthetic edit\n");
  await expect("index-not-worktree", options(), fakeClean, 0, "clean");
  git(target, ["add", "--", "clean.txt"]);
  await expect("D-index-differs-HEAD", options(), fakeClean, 2, "index_tree_mismatch");
  git(target, ["commit", "--quiet", "-m", "Synthetic index update"]);
  await expect(
    "E-wrong-target-SHA",
    { ...options(), targetSha: "0".repeat(40) },
    fakeClean,
    2,
    "checkout_identity_mismatch",
  );
  await expect(
    "E-wrong-trusted-SHA",
    { ...options(), trustedSha: "0".repeat(40) },
    fakeClean,
    2,
    "checkout_identity_mismatch",
  );
  await expect(
    "missing-trusted-pin",
    { ...options(), trustedSha: undefined },
    fakeClean,
    2,
    "invalid_commit_reference",
  );
  const partial = repository("partial", { "file.txt": "Synthetic\n" });
  appendFileSync(path.join(partial, ".git", "config"), "\n[extensions]\n\tpartialClone = origin\n");
  await expect(
    "F-partial-clone",
    { ...options(), targetRepo: partial, targetSha: options().targetSha },
    fakeClean,
    2,
    "unsupported_checkout",
  );
  const sparse = repository("sparse", { "file.txt": "Synthetic\n" });
  appendFileSync(path.join(sparse, ".git", "config"), "\n[core]\n\tsparseCheckout = true\n");
  await expect(
    "F-sparse-checkout",
    { ...options(), targetRepo: sparse },
    fakeClean,
    2,
    "incomplete_checkout",
  );
  const missing = repository("incomplete", { "file.txt": "Synthetic\n" });
  rmSync(path.join(missing, ".git", "index"));
  await expect(
    "F-missing-index",
    { ...options(), targetRepo: missing, targetSha: git(missing, ["rev-parse", "HEAD"]).trim() },
    fakeClean,
    2,
    "index_tree_mismatch",
  );
  const missingObject = repository("missing-object", { "file.txt": "Missing synthetic blob\n" });
  const missingOid = git(missingObject, ["ls-files", "--stage"]).split(" ")[1];
  rmSync(path.join(missingObject, ".git", "objects", missingOid.slice(0, 2), missingOid.slice(2)));
  let incompleteInvokedScanner = false;
  await expect(
    "F-missing-object",
    {
      ...options(),
      targetRepo: missingObject,
      targetSha: git(missingObject, ["rev-parse", "HEAD"]).trim(),
    },
    async () => {
      incompleteInvokedScanner = true;
      return cleanReport(missingObject);
    },
    2,
    "incomplete_checkout",
  );
  check("F-incomplete-blocked-before-scanner", !incompleteInvokedScanner);
  const saved = process.env.GIT_INDEX_FILE;
  try {
    process.env.GIT_INDEX_FILE = "";
    await expect("G-unexpected-index-empty", options(), fakeClean, 2, "unexpected_git_index_file");
    process.env.GIT_INDEX_FILE = path.join(suite, "foreign-index");
    await expect("G-unexpected-index-path", options(), fakeClean, 2, "unexpected_git_index_file");
  } finally {
    if (saved === undefined) {
      delete process.env.GIT_INDEX_FILE;
    } else {
      process.env.GIT_INDEX_FILE = saved;
    }
    originalEnvRestored = process.env.GIT_INDEX_FILE === saved;
  }

  for (const [name, report] of [
    ["invalid-json-value", "{not JSON"],
    ["missing-report", undefined],
    ["empty-object", {}],
    ["wrong-code", { ...cleanReport(), code: 99 }],
    ["missing-count", { ...cleanReport(), blobs: undefined }],
  ]) {
    await expect("I-" + name, options(), async () => report, 2, "invalid_scanner_report");
  }
  try {
    validateReport("{", { entries: 1, uniqueBlobs: 1 });
    check("I-malformed-JSON", false);
  } catch (error) {
    check("I-malformed-JSON", error.reason === "invalid_scanner_report");
  }
  await expect(
    "I-incomplete-success",
    options(),
    async () => ({ ...cleanReport(), blobs: 0 }),
    2,
    "inconsistent_scanner_report",
  );
  await expect(
    "I-exit-findings-mismatch",
    options(),
    async () => ({ ...cleanReport(), findings: 1 }),
    2,
    "inconsistent_scanner_report",
  );
  await expect(
    "H-scanner-throws-private-message",
    options(),
    async () => {
      throw new Error(canary.toString());
    },
    2,
    "ci_error",
  );
  const filtered = await expect(
    "redaction-extra-fields",
    options(),
    async () => ({ ...cleanReport(), Secret: canary.toString(), stderr: canary.toString() }),
    0,
    "clean",
  );
  check(
    "redaction-output-whitelist",
    !Object.hasOwn(filtered, "Secret") && !Object.hasOwn(filtered, "stderr") && safe(filtered),
  );
  await expect(
    "postcheck-index-changed",
    options(),
    async () => {
      const report = cleanReport();
      put(target, "changed.txt", "Synthetic postcheck change\n");
      git(target, ["add", "--", "changed.txt"]);
      return report;
    },
    2,
    "checkout_changed_or_unverifiable",
  );
  git(target, ["commit", "--quiet", "-m", "Synthetic postcheck fixture"]);
  const controller = new AbortController();
  const childScript =
    "const cp=require('node:child_process');const fs=require('node:fs');const child=cp.spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'});fs.writeFileSync(process.argv[1],JSON.stringify([process.pid,child.pid]));setInterval(()=>{},1000);";
  const pidFile = path.join(suite, "owned-pids.json");
  await expect(
    "J-timeout-descendants",
    options(),
    async () => {
      const result = await execute(process.execPath, ["-e", childScript, pidFile], {
        cwd: suite,
        env,
        timeoutMs: 1000,
        cap: 1024,
      });
      check("J-timeout-result", result.failure === "timeout");
      if (existsSync(pidFile)) {
        for (const pid of JSON.parse(readFileSync(pidFile, "utf8"))) {
          pidSet.add(pid);
        }
      }
      return { ...cleanReport(), code: 2, phase: "scanner", reason: "timeout" };
    },
    2,
    "scanner_blocked",
  );
  await expect(
    "J-cancellation",
    { ...options(), signal: controller.signal },
    async () => {
      controller.abort();
      return cleanReport();
    },
    2,
    "interrupted_or_timeout",
  );
  check("J-descendants-terminated", pidSet.size === 2 && [...pidSet].every(gone));

  const workflow = readFileSync(path.join(root, ".github/workflows/security-secrets.yml"), "utf8");
  check(
    "workflow-actions-pinned",
    [...workflow.matchAll(/uses: (\S+)/g)].every((m) =>
      /^actions\/(checkout|setup-node)@[a-f0-9]{40}$/.test(m[1]),
    ),
  );
  check(
    "workflow-events-permissions",
    workflow.includes("pull_request:") &&
      workflow.includes("push:") &&
      workflow.includes("workflow_dispatch:") &&
      workflow.includes("contents: read") &&
      !workflow.includes("pull_request_target") &&
      !workflow.includes("continue-on-error"),
  );
  check(
    "workflow-no-target-execution-or-install",
    !/npm (ci|install|run)|\$\{\{\s*secrets\.|git add|git push|vercel|working-directory: target/.test(
      workflow,
    ),
  );
  check(
    "workflow-no-trusted-ref-fallback",
    workflow.includes("vars.ZUMA_SECURITY_TRUSTED_SHA") &&
      !workflow.includes("vars.ZUMA_SECURITY_TRUSTED_SHA ||"),
  );
  check(
    "workflow-cleanup-always",
    workflow.includes("if: always()") &&
      workflow.includes("BETTERLEAKS_SHA256:") &&
      !workflow.includes("GITHUB_ENV"),
  );
  check("J-environment-restored", originalEnvRestored);
} catch {
  check("harness", false, { reason: "controlled_test_harness_error" });
} finally {
  try {
    await disposeRuntime();
    await removeTemporaryTree(suite, "zuma-ci-tests-");
    cleaned = !existsSync(suite);
  } catch {
    check("J-cleanup", false, { reason: "cleanup_error" });
  }
}
check("J-suite-removed", cleaned);
check("J-no-process-survivors", [...pidSet].every(gone));
check(
  "J-no-runtime-residue",
  readdirSync(os.tmpdir()).every(
    (name) =>
      baseline.has(name) || !/^(zuma-ci-scan-|zuma-secret-scan-|zuma-security-runtime-)/.test(name),
  ),
);
const totals = {
  passed: rows.filter((r) => r.status === "passed").length,
  failed: rows.filter((r) => r.status === "failed").length,
};
process.stdout.write(
  JSON.stringify({
    totals,
    elapsedMs: Math.round(performance.now() - started),
    platform: process.platform,
    allRequirementsVerified: false,
    limitations: [
      "GitHub Actions todavía no ejecutado",
      "El canario no demuestra cobertura universal",
      "Los grupos POSIX no controlan nuevas sesiones",
    ],
    rows,
  }) + "\n",
);
process.exitCode = totals.failed === 0 ? 0 : 2;
