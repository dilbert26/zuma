import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  writeFileSync,
  realpathSync,
  mkdtempSync,
  linkSync,
  unlinkSync,
  symlinkSync,
  rmdirSync,
  lstatSync,
  copyFileSync,
  readFileSync,
  existsSync,
  renameSync,
  truncateSync,
  appendFileSync,
} from "node:fs";
import { createHash, randomBytes } from "node:crypto";
import * as fsAsync from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  scanIndex,
  execute,
  environment,
  loadApprovedBinaries,
  readPinnedRegistry,
  runCli,
  disposeRuntime,
  removeTemporaryTree,
  verifyScanner,
  sameScanner,
  scannerSecurity,
  checkedScannerExecution,
  scannerCanary,
  SELFTEST,
} from "../../scripts/security/scan-secrets.mjs";

async function stdinRegressions() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zuma-security-tests-stdin-"));
  const results = [];
  let cleaned = false;
  let runtimeCleaned = false;
  const record = (id, output, passed) =>
    results.push({
      id,
      mechanism: "native_executor",
      code: output.status,
      reason: output.failure,
      passed,
    });
  try {
    writeFileSync(path.join(directory, "git-global.conf"), "");
    writeFileSync(path.join(directory, "git-system.conf"), "");
    const env = environment(directory);
    const repository = path.join(directory, "repository");
    const initialized = spawnSync("git", ["init", "-q", repository], {
      cwd: directory,
      env,
      shell: false,
      windowsHide: true,
      timeout: 5000,
      encoding: null,
    });
    if (initialized.error || initialized.status !== 0 || initialized.stderr.length) {
      throw new Error("synthetic_stdin_setup_failed");
    }
    const options = { cwd: directory, env, timeoutMs: 5000 };
    const complete = (output, code = 0) =>
      output.status === code &&
      !output.failure &&
      output.inputComplete &&
      output.outputComplete &&
      output.stderr.length === 0;
    for (const [id, args, expected] of [
      ["stdin-absent-fast-git", ["-C", repository, "rev-parse", "--is-inside-work-tree"], 0],
      ["stdin-absent-git-code-one", ["-C", repository, "config", "--get", "zuma.absent"], 1],
      [
        "stdin-linux-config-regression",
        [
          "config",
          "--file",
          path.join(repository, ".git", "config"),
          "--no-includes",
          "--name-only",
          "--get-regexp",
          "^(include\\.|includeif\\.|extensions\\.partialclone$|remote\\..*\\.promisor$|core\\.alternaterefscommand$)",
        ],
        1,
      ],
    ]) {
      const outputs = [];
      for (let attempt = 0; attempt < 12; attempt += 1) {
        outputs.push(await execute("git", args, options));
      }
      record(
        id,
        outputs[0],
        outputs.every((output) => complete(output, expected)),
      );
    }
    const reader =
      "const h=require('node:crypto').createHash('sha256');" +
      "process.stdin.on('data',b=>h.update(b));" +
      "process.stdin.on('end',()=>process.stdout.write(h.digest('hex')));";
    for (const [id, input] of [
      ["stdin-explicit-empty-buffer", Buffer.alloc(0)],
      ["stdin-complete-large-input", randomBytes(1024 * 1024)],
    ]) {
      const output = await execute(process.execPath, ["-e", reader], {
        ...options,
        input,
        requireEof: true,
      });
      record(
        id,
        output,
        complete(output) &&
          output.stdout.toString() === createHash("sha256").update(input).digest("hex"),
      );
    }
    for (const [id, program] of [
      [
        "stdin-closed-early",
        "require('node:fs').closeSync(0);setTimeout(()=>process.exit(0),1000)",
      ],
      ["stdin-large-incomplete", "process.exit(0)"],
    ]) {
      const output = await execute(process.execPath, ["-e", program], {
        ...options,
        input: Buffer.alloc(4 * 1024 * 1024, 65),
        requireEof: true,
      });
      record(
        id,
        output,
        !output.inputComplete && ["input_error", "incomplete_input"].includes(output.failure),
      );
    }
    const waiting = ["-e", "setInterval(()=>{},1000)"];
    const timeout = await execute(process.execPath, waiting, { ...options, timeoutMs: 100 });
    record("stdin-absent-timeout", timeout, timeout.failure === "timeout");
    const aborter = new AbortController();
    const timer = setTimeout(() => aborter.abort(), 100);
    try {
      const output = await execute(process.execPath, waiting, {
        ...options,
        signal: aborter.signal,
      });
      record("stdin-absent-abort", output, output.failure === "interrupted");
    } finally {
      clearTimeout(timer);
    }
  } catch {
    results.push({ id: "stdin-regression-execution", passed: false, reason: "controlled_failure" });
  } finally {
    try {
      await disposeRuntime();
      runtimeCleaned = true;
    } finally {
      await removeTemporaryTree(directory, "zuma-security-tests-");
      cleaned = !existsSync(directory);
    }
  }
  results.push({ id: "stdin-regression-cleanup", passed: cleaned && runtimeCleaned });
  // finish confirma entrega al sistema, no consumo completo por el proceso hijo.
  return results;
}

async function effectiveIndexRegressions() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zuma-security-tests-index-"));
  const rows = [];
  let unchanged = true;
  let isolated = true;
  const binary = process.env.BETTERLEAKS_BIN;
  const sha256 = process.env.BETTERLEAKS_SHA256;
  const digest = (file) =>
    existsSync(file) ? createHash("sha256").update(readFileSync(file)).digest("hex") : null;
  try {
    if (!binary || !sha256) {
      return [
        {
          id: "effective-index-real-engine",
          status: "not_executed",
          reason: "verified_engine_required",
        },
      ];
    }
    writeFileSync(path.join(directory, "git-global.conf"), "");
    writeFileSync(path.join(directory, "git-system.conf"), "");
    const env = environment(directory);
    const repo = path.join(directory, "repository");
    mkdirSync(repo);
    const git = (args, indexFile) => {
      const output = spawnSync(
        "git",
        [
          "-c",
          "core.hooksPath=" + path.join(directory, "no-hooks"),
          "-c",
          "core.autocrlf=false",
          "-c",
          "core.fsmonitor=false",
          "-c",
          "user.name=Zuma Isolated Test",
          "-c",
          "user.email=zuma@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "-C",
          repo,
          ...args,
        ],
        {
          cwd: directory,
          env: { ...env, ...(indexFile ? { GIT_INDEX_FILE: indexFile } : {}) },
          shell: false,
          windowsHide: true,
          encoding: null,
          timeout: 10000,
        },
      );
      if (output.error || output.status !== 0 || output.stderr.length) {
        throw new Error("synthetic_index_setup_failed");
      }
      return output.stdout;
    };
    git(["init", "-q"]);
    const normal = path.join(repo, ".git", "index");
    const locked = path.join(repo, ".git", "index.lock");
    const partial = path.join(repo, ".git", "next-index-123.lock");
    const fixture = path.join(repo, "fixture.txt");
    const stage = (data, indexFile = normal) => {
      writeFileSync(fixture, data);
      git(["add", "--", "fixture.txt"], indexFile);
    };
    const clean = Buffer.from("export const answer = 42;\n");
    stage(clean);
    mkdirSync(path.join(repo, "scripts", "security"), { recursive: true });
    mkdirSync(path.join(repo, "security"));
    copyFileSync(
      fileURLToPath(new URL("../../scripts/security/scan-secrets.mjs", import.meta.url)),
      path.join(repo, "scripts", "security", "scan-secrets.mjs"),
    );
    copyFileSync(
      fileURLToPath(new URL("../../security/approved-binaries.json", import.meta.url)),
      path.join(repo, "security", "approved-binaries.json"),
    );
    async function check(id, indexFile, code, reason, injected) {
      const before = [normal, locked, partial].map(digest);
      const output = await scanIndex(
        { repo, betterleaks: binary, betterleaksSha256: sha256, indexFile },
        async (file, args, options) => {
          isolated &&=
            file === binary
              ? !("GIT_INDEX_FILE" in options.env)
              : realpathSync.native(options.env.GIT_INDEX_FILE) ===
                realpathSync.native(indexFile ?? normal);
          return injected ? injected(file, args, options) : execute(file, args, options);
        },
      );
      const stable = before.every(
        (value, index) => value === digest([normal, locked, partial][index]),
      );
      if (!injected) {
        unchanged &&= stable;
      }
      rows.push({
        id,
        mechanism: "real_betterleaks_temporary_index",
        code: output.code,
        phase: output.phase,
        reason: output.reason,
        indexesUnchanged: stable,
        passed: output.code === code && output.reason === reason && (injected ? !stable : stable),
      });
      return output;
    }
    await check("index-A-normal-clean", normal, 0, "clean");
    copyFileSync(normal, locked);
    stage(scannerCanary(), locked);
    await check("index-B-commit-a-effective-secret", locked, 1, "findings");
    copyFileSync(normal, partial);
    copyFileSync(locked, normal);
    await check("index-C-partial-clean-normal-secret", partial, 0, "clean");
    copyFileSync(partial, normal);
    writeFileSync(fixture, clean);
    for (const [id, selector] of [
      ["index-D-relative-CLI", ".git" + path.sep + "index.lock"],
      ["index-E-absolute-CLI", locked],
    ]) {
      const before = [normal, locked].map(digest);
      const output = spawnSync(
        process.execPath,
        [path.join(repo, "scripts", "security", "scan-secrets.mjs")],
        {
          cwd: repo,
          env: {
            ...env,
            BETTERLEAKS_BIN: binary,
            BETTERLEAKS_SHA256: sha256,
            GIT_INDEX_FILE: selector,
          },
          shell: false,
          windowsHide: true,
          encoding: "utf8",
          timeout: 90000,
          maxBuffer: 2097152,
        },
      );
      let result;
      try {
        result = JSON.parse(output.stdout);
      } catch {}
      const stable = before.every((value, index) => value === digest([normal, locked][index]));
      unchanged &&= stable;
      rows.push({
        id,
        mechanism: "real_CLI",
        code: output.status,
        reason: result?.reason,
        indexesUnchanged: stable,
        passed:
          output.status === 1 &&
          result?.reason === "findings" &&
          !output.error &&
          output.stderr.length === 0 &&
          stable,
      });
    }
    const outside = path.join(directory, "index");
    copyFileSync(locked, outside);
    await check("index-F-external-rejected", outside, 2, "unsupported_effective_index");
    await check(
      "index-F-parent-traversal-rejected",
      repo + path.sep + ".git" + path.sep + ".." + path.sep + ".git" + path.sep + "index.lock",
      2,
      "unsupported_effective_index",
    );
    await check(
      "index-F-unknown-name-rejected",
      path.join(repo, ".git", "unknown-index"),
      2,
      "unsupported_effective_index",
    );
    await check(
      "index-G-missing-no-fallback",
      path.join(repo, ".git", "next-index-999.lock"),
      2,
      "unavailable_effective_index",
    );
    await check("index-G-empty-no-fallback", "", 2, "invalid_effective_index");
    await check("index-G-null-no-fallback", null, 2, "invalid_effective_index");
    const link = path.join(repo, ".git", "next-index-456.lock");
    let linked = false;
    try {
      symlinkSync(
        process.platform === "win32" ? directory : locked,
        link,
        process.platform === "win32" ? "junction" : "file",
      );
      linked = true;
    } catch {
      rows.push({
        id: "index-H-link-rejected",
        status: "not_verified",
        reason: "link_creation_unavailable",
      });
    }
    if (linked) {
      try {
        await check("index-H-link-rejected", link, 2, "unsafe_effective_index");
      } finally {
        if (process.platform === "win32") {
          rmdirSync(link);
        } else {
          unlinkSync(link);
        }
      }
    }
    const malformed = path.join(repo, ".git", "next-index-789.lock");
    writeFileSync(malformed, "synthetic invalid index\n");
    await check("index-I-invalid-no-fallback", malformed, 2, "git_error");
    let changed = false;
    await check(
      "index-J-change-detected",
      locked,
      2,
      "index_changed",
      async (file, args, options) => {
        const output = await execute(file, args, options);
        if (file === binary && options.phase === "scanner" && !changed) {
          copyFileSync(normal, locked);
          changed = true;
        }
        return output;
      },
    );
    rows.push({ id: "index-K-Git-only-environment", passed: isolated });
    unlinkSync(locked);
    git(["commit", "-qm", "test: initial synthetic tree"]);
    copyFileSync(normal, locked);
    stage(scannerCanary(), locked);
    const selected = git(["write-tree"], locked).toString().trim();
    await check("index-L-commit-a-selected-tree", locked, 1, "findings");
    unlinkSync(locked);
    git(["commit", "-qam", "test: synthetic commit-a"]);
    rows.push({
      id: "index-L-real-commit-a-tree",
      passed: git(["rev-parse", "HEAD^{tree}"]).toString().trim() === selected,
    });
    stage(clean, partial);
    const selectedPartial = git(["write-tree"], partial).toString().trim();
    await check("index-L-partial-selected-tree", partial, 0, "clean");
    git(["commit", "-qm", "test: synthetic partial commit", "--only", "--", "fixture.txt"]);
    rows.push({
      id: "index-L-real-partial-tree",
      passed: git(["rev-parse", "HEAD^{tree}"]).toString().trim() === selectedPartial,
    });
    rows.push({ id: "index-M-read-only-indexes", passed: unchanged });
  } catch {
    rows.push({
      id: "effective-index-regression-execution",
      passed: false,
      reason: "controlled_failure",
    });
  } finally {
    try {
      await disposeRuntime();
    } finally {
      await removeTemporaryTree(directory, "zuma-security-tests-");
    }
  }
  rows.push({ id: "effective-index-regression-cleanup", passed: !existsSync(directory) });
  return rows;
}

async function registryReadRegressions() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "zuma-security-tests-registry-"));
  const rows = [];
  const sample = Buffer.from(
    JSON.stringify([
      {
        path: "fixtures/public.ico",
        blob: "a".repeat(40),
        sha256: "b".repeat(64),
        reason: "Synthetic review fixture",
        type: "image/x-icon",
      },
    ]),
  );
  const pin = createHash("sha256").update(sample).digest("hex");
  let sequence = 0;
  const fixture = (data = sample) => {
    const file = path.join(directory, "fixture-" + sequence++ + ".json");
    writeFileSync(file, data);
    return file;
  };
  async function check(id, file, expectedReason, options = {}) {
    let opens = 0;
    let closes = 0;
    let readBytes = 0;
    let mutated = false;
    const io = {
      ...options.io,
      open: async (target, flags) => {
        const handle = await fsAsync.open(target, flags);
        opens += 1;
        return {
          stat: (settings) => handle.stat(settings),
          read: async (...args) => {
            if (options.mutate && !mutated) {
              mutated = true;
              await options.mutate(target);
            }
            if (options.readError) {
              throw new Error("synthetic_read_failure");
            }
            const result = await handle.read(...args);
            readBytes += result.bytesRead;
            return result;
          },
          close: async () => {
            closes += 1;
            await handle.close();
          },
        };
      },
    };
    let reason = "accepted";
    let data;
    try {
      data = await readPinnedRegistry(file, options.pin ?? pin, io);
    } catch (error) {
      reason = error.reason ?? "unexpected_error";
    }
    rows.push({
      id,
      mechanism: options.mechanism ?? "native_fixture_io",
      reason,
      code: reason === "accepted" ? 0 : 2,
      opens,
      closes,
      readBytes,
      passed:
        reason === expectedReason &&
        opens === closes &&
        readBytes <= 65536 &&
        (reason !== "accepted" || data.equals(sample)) &&
        (!options.mutate || mutated),
    });
  }
  try {
    await check("registry-A-valid-pinned-fixture", fixture(), "accepted");
    await check(
      "registry-B-altered-content",
      fixture(Buffer.from(sample.toString().replace("Synthetic", "Different"))),
      "unreviewed_binary_registry",
    );
    await check("registry-C-wrong-pin", fixture(), "unreviewed_binary_registry", {
      pin: "0".repeat(64),
    });
    const symbolic = path.join(directory, "symbolic.json");
    try {
      symlinkSync(fixture(), symbolic, "file");
      await check("registry-D-native-symbolic-link", symbolic, "invalid_binary_registry");
    } catch {
      rows.push({
        id: "registry-D-native-symbolic-link",
        status: "not_verified",
        reason: "file_symlink_requires_unavailable_privilege",
      });
    }
    const simulatedLink = fixture();
    await check("registry-D-symbolic-metadata-blocked", simulatedLink, "invalid_binary_registry", {
      mechanism: "simulated_symbolic_metadata",
      io: {
        lstat: async (file) => {
          const info = await fsAsync.lstat(file, { bigint: true });
          return file === simulatedLink
            ? Object.assign(Object.create(info), { isSymbolicLink: () => true })
            : info;
        },
      },
    });
    const target = path.join(directory, "target");
    const redirect = path.join(directory, "redirect");
    mkdirSync(target);
    writeFileSync(path.join(target, "registry.json"), sample);
    let redirectCreated = false;
    try {
      symlinkSync(target, redirect, process.platform === "win32" ? "junction" : "dir");
      redirectCreated = true;
      await check(
        "registry-E-parent-reparse-or-link",
        path.join(redirect, "registry.json"),
        "invalid_binary_registry",
      );
    } catch {
      rows.push({
        id: "registry-E-parent-reparse-or-link",
        status: "not_verified",
        reason: "directory_link_unavailable",
      });
    } finally {
      if (redirectCreated) {
        if (process.platform === "win32") {
          rmdirSync(redirect);
        } else {
          unlinkSync(redirect);
        }
      }
    }
    await check("registry-F-directory", target, "invalid_binary_registry");
    await check(
      "registry-G-size-limit",
      fixture(Buffer.alloc(65537, 65)),
      "invalid_binary_registry",
    );
    await check("registry-H-modified-before-read", fixture(), "invalid_binary_registry", {
      mutate: async (file) => appendFileSync(file, " "),
    });
    await check("registry-I-replaced-during-read", fixture(), "invalid_binary_registry", {
      mutate: async (file) => {
        renameSync(file, file + ".old");
        writeFileSync(file, sample);
      },
    });
    await check("registry-J-read-error", fixture(), "binary_registry_error", { readError: true });
    const invalid = fixture(Buffer.from("{"));
    let parseCalls = 0;
    let reason;
    const parse = JSON.parse;
    try {
      JSON.parse = (...args) => {
        parseCalls += 1;
        return parse(...args);
      };
      await loadApprovedBinaries(invalid);
    } catch (error) {
      reason = error.reason;
    } finally {
      JSON.parse = parse;
    }
    rows.push({
      id: "registry-K-invalid-json-before-parse",
      code: 2,
      reason,
      parseCalls,
      passed: reason === "unreviewed_binary_registry" && parseCalls === 0,
    });
    const unreviewed = fixture();
    let unauthorizedReason;
    try {
      await loadApprovedBinaries(unreviewed);
    } catch (error) {
      unauthorizedReason = error.reason;
    }
    rows.push({
      id: "registry-A-no-fixture-authorization",
      code: 2,
      reason: unauthorizedReason,
      passed: unauthorizedReason === "unreviewed_binary_registry",
    });
    rows.push({
      id: "registry-L-descriptors-closed",
      passed: rows
        .filter((row) => row.opens !== undefined)
        .every((row) => row.opens === row.closes),
    });
    rows.push({
      id: "registry-M-platform",
      platform: process.platform,
      passed: ["win32", "linux"].includes(process.platform),
    });
  } catch {
    rows.push({ id: "registry-regression-execution", passed: false, reason: "controlled_failure" });
  } finally {
    try {
      await disposeRuntime();
    } finally {
      await removeTemporaryTree(directory, "zuma-security-tests-");
    }
  }
  rows.push({ id: "registry-regression-cleanup", passed: !existsSync(directory) });
  return rows;
}

if (process.argv.length === 3 && process.argv[2] === "--registry-only") {
  const start = performance.now();
  const rows = await registryReadRegressions();
  const totals = {
    passed: rows.filter((row) => row.passed === true).length,
    failed: rows.filter((row) => row.passed === false).length,
    not_verified: rows.filter((row) => row.status === "not_verified").length,
  };
  await new Promise((resolve) =>
    process.stdout.write(
      JSON.stringify({
        platform: process.platform,
        totalMs: Math.round(performance.now() - start),
        totals,
        rows,
        allRequirementsVerified: totals.failed === 0 && totals.not_verified === 0,
      }) + "\n",
      resolve,
    ),
  );
  process.exit(totals.failed ? 2 : 0);
}

if (process.argv.length === 3 && ["--stdin-only", "--index-only"].includes(process.argv[2])) {
  const started = performance.now();
  const results = await (process.argv[2] === "--index-only"
    ? effectiveIndexRegressions()
    : stdinRegressions());
  const passed = results.filter((row) => row.passed).length;
  await new Promise((resolve) =>
    process.stdout.write(
      JSON.stringify({
        platform: process.platform,
        totalMs: Math.round(performance.now() - started),
        totals: { passed, failed: results.length - passed },
        rows: results,
        knownLimitation: "finish_does_not_prove_child_consumption",
      }) + "\n",
      resolve,
    ),
  );
  process.exit(passed === results.length ? 0 : 2);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const configArgs = process.argv.slice(2);
const betterleaks =
  configArgs.length === 2 && configArgs[0] === "--betterleaks"
    ? configArgs[1]
    : process.env.BETTERLEAKS_BIN;
const configuredSha256 = process.env.BETTERLEAKS_SHA256;
const realReady =
  !!betterleaks &&
  path.isAbsolute(betterleaks) &&
  typeof configuredSha256 === "string" &&
  /^[a-fA-F0-9]{64}$/.test(configuredSha256);
const rows = [];
const limitations = [
  {
    id: "engine_detection_coverage",
    description:
      "El canario verifica un caso conocido; no demuestra detección universal ni cobertura íntegra de cada entrada.",
  },
];
const requirementsPending = [];
let rawReports = 0;
const realEngineResponses = {};
const realSelftests = [];
let syntheticEngineResponses = 0;
let rawRedactionPassed = true;
let boundaryPassed = true;
let cleanupVerified = false;
let processCleanupVerified = false;
let runtimeCleanupVerified = false;
const ownedPids = new Set();
const createdLinks = [];
const began = performance.now();
const suite = mkdtempSync(path.join(os.tmpdir(), "zuma-security-tests-"));
try {
  rows.push(...(await stdinRegressions()));
  rows.push(...(await effectiveIndexRegressions()));
  rows.push(...(await registryReadRegressions()));
  const sourceFile = path.join(root, "scripts", "security", "scan-secrets.mjs");
  const reviewed = await loadApprovedBinaries();
  const npmUserConfig = path.join(suite, "npm-user.conf");
  const npmGlobalConfig = path.join(suite, "npm-global.conf");
  writeFileSync(npmUserConfig, "");
  writeFileSync(npmGlobalConfig, "");
  writeFileSync(path.join(suite, "git-global.conf"), "");
  writeFileSync(path.join(suite, "git-system.conf"), "");
  const value = randomBytes(48).toString("hex");
  const fixture = Buffer.from('api_key = "' + value + '"\n');
  const clean = Buffer.from("export const answer = 42;\n");
  const safe = (data) =>
    [
      value,
      value.slice(0, 16),
      value.slice(-16),
      scannerCanary().toString().trim(),
      scannerCanary().toString().trim().slice(-16),
    ].every((part) => !Buffer.from(data).includes(Buffer.from(part)));

  const raw = (file, args, input, cwd = suite) =>
    spawnSync(file, args, {
      cwd,
      env: {
        ...environment(suite),
        ...(configuredSha256 ? { BETTERLEAKS_SHA256: configuredSha256 } : {}),
        NPM_CONFIG_USERCONFIG: npmUserConfig,
        NPM_CONFIG_GLOBALCONFIG: npmGlobalConfig,
        NPM_CONFIG_UPDATE_NOTIFIER: "false",
      },
      input,
      shell: false,
      windowsHide: true,
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
      encoding: null,
    });
  const git = (repo, args, input) => {
    const output = raw(
      "git",
      [
        "-c",
        "core.autocrlf=false",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=" + path.join(suite, "no-hooks"),
        "-c",
        "user.name=Zuma Isolated Audit",
        "-c",
        "user.email=zuma-audit@example.invalid",
        "-c",
        "commit.gpgsign=false",
        "-C",
        repo,
        ...args,
      ],
      input,
    );
    if (output.status !== 0 || output.error || output.stderr.length) {
      throw new Error("Test Git setup failed");
    }
    return output.stdout;
  };
  const repo = (name, data = clean) => {
    const target = path.join(suite, name);
    mkdirSync(target);
    git(target, ["init", "-q"]);
    if (data !== null) {
      writeFileSync(path.join(target, "fixture.txt"), data);
      git(target, ["add", "--", "fixture.txt"]);
    }
    return target;
  };
  const write = (target, name, data) => writeFileSync(path.join(target, name), data);
  const add = (target, ...names) => git(target, ["add", "--", ...names]);
  const commit = (target, message) => git(target, ["commit", "-qm", message]);
  const blob = (target, data) =>
    git(target, ["hash-object", "-w", "--stdin"], data).toString().trim();
  const index = (target, mode, oid, name, stage = 0) =>
    git(
      target,
      ["update-index", "-z", "--index-info"],
      Buffer.from(mode + " " + oid + " " + stage + "\t" + name + "\0"),
    );
  const response = (status, stdout = "[]", stderr = "") => ({
    status,
    signal: null,
    failure: null,
    inputComplete: true,
    outputComplete: true,
    stdout: Buffer.from(stdout),
    stderr: Buffer.from(stderr),
  });
  async function traced(file, args, options) {
    boundaryPassed &&=
      options.env.GIT_NO_LAZY_FETCH === "1" &&
      options.env.GIT_CONFIG_GLOBAL === path.join(options.cwd, "git-global.conf") &&
      options.env.GIT_CONFIG_SYSTEM === path.join(options.cwd, "git-system.conf") &&
      !("Path" in options.env) &&
      !("BETTERLEAKS_CONFIG" in options.env) &&
      !("GITLEAKS_CONFIG_TOML" in options.env) &&
      realpathSync.native(path.dirname(options.cwd)) === realpathSync.native(os.tmpdir()) &&
      path.basename(options.cwd).startsWith("zuma-secret-scan-");
    const output = await execute(file, args, options);
    if (file === betterleaks && !output.failure && Number.isInteger(output.status)) {
      const phase = options.phase;
      realEngineResponses[phase] = (realEngineResponses[phase] ?? 0) + 1;
      if (["selftest_positive", "selftest_clean"].includes(phase)) {
        let findings;
        try {
          findings = JSON.parse(output.stdout.toString());
        } catch {}
        realSelftests.push({
          phase,
          code: output.status,
          fixedInput: options.input.equals(scannerCanary()),
          expectedRule:
            Array.isArray(findings) && findings.some((item) => item.RuleID === SELFTEST.rule),
          count: Array.isArray(findings) ? findings.length : null,
          redacted: Array.isArray(findings) && findings.every((item) => item.Secret === "REDACTED"),
        });
      }
    }
    if (
      file === betterleaks &&
      args[0] === "stdin" &&
      options.phase === "scanner" &&
      [0, 10].includes(output.status) &&
      !output.failure &&
      output.stderr.length === 0
    ) {
      rawReports += 1;
      rawRedactionPassed &&= safe(output.stdout);
    }
    return output;
  }
  async function check(id, target, code, phase, reason, options = {}, injected = traced) {
    const start = performance.now();
    const output = await scanIndex(
      { repo: target, betterleaks, betterleaksSha256: configuredSha256, ...options },
      injected,
    );
    const expectedReasons = Array.isArray(reason) ? reason : [reason];
    const passed =
      output.code === code &&
      output.phase === phase &&
      expectedReasons.includes(output.reason) &&
      safe(JSON.stringify(output));
    rows.push({
      id,
      code: output.code,
      phase: output.phase,
      reason: output.reason,
      expected: { code, phase, reasons: expectedReasons },
      passed,
      entries: output.entries,
      blobs: output.blobs,
      findings: output.findings,
      ms: Math.round(performance.now() - start),
    });
    return output;
  }
  const scannerResult = (data, target = suite, extra = []) =>
    raw(
      betterleaks,
      [
        "stdin",
        "--validation=false",
        "--redact=100",
        "--no-banner",
        "--no-color",
        "--log-level=error",
        "--report-format=json",
        "--report-path=-",
        ...extra,
      ],
      data,
      target,
    );
  function native(id, target, expected) {
    const start = performance.now();
    const output = raw(betterleaks, [
      "git",
      target,
      "--pre-commit",
      "--staged",
      "--validation=false",
      "--redact=100",
      "--no-banner",
      "--no-color",
      "--log-level=error",
      "--report-format=json",
      "--report-path=-",
    ]);
    rows.push({
      id,
      code: output.status,
      passed:
        output.status === expected &&
        !output.error &&
        output.stderr.length === 0 &&
        safe(output.stdout),
      ms: Math.round(performance.now() - start),
    });
  }

  // Adaptador exclusivo de pruebas: bytes reales ficticios, metadatos de carrera simulados.
  // La CLI no puede proporcionar este adaptador ni declarar ACL verificadas.
  async function guardCase(id, change, expectedReason = "accepted") {
    const start = performance.now();
    const file = path.join(suite, id + ".bin");
    const bytes = Buffer.from("synthetic executable fixture\n");
    writeFileSync(file, bytes);
    const digest = createHash("sha256").update(bytes).digest("hex");
    const initial = await fsAsync.lstat(file, { bigint: true });
    const state = {
      ctimeMs: initial.ctimeMs,
      metadata: {},
      fingerprint: "test-acl",
      complete: true,
    };
    let reads = 0;
    let closed = 0;
    let opened = 0;
    const decorate = (value) =>
      Object.assign(Object.create(Object.getPrototypeOf(value)), value, {
        ctimeMs: state.ctimeMs,
        ctimeNs: state.ctimeMs * 1000000n + (initial.ctimeNs % 1000000n),
        ...state.metadata,
      });
    const io = {
      lstat: async (target) => decorate(await fsAsync.lstat(target, { bigint: true })),
      realpath: async (target) => state.canonical ?? fsAsync.realpath(target),
      security: async () => ({ fingerprint: state.fingerprint, complete: state.complete }),
      open: async (...args) => {
        const handle = await fsAsync.open(...args);
        opened++;
        return {
          stat: async () => decorate(await handle.stat({ bigint: true })),
          read: async (...input) => {
            const result = await handle.read(...input);
            reads++;
            state.onRead?.();
            return result;
          },
          close: async () => {
            closed++;
            await handle.close();
          },
        };
      },
    };
    const identity = await verifyScanner(file, digest, suite, () => {}, io);
    const originalCtime = identity.info.ctimeMs;
    const originalCtimeNs = identity.info.ctimeNs;
    const readsBefore = reads;
    await change({ state, file, initial, bytes, identity });
    let reason = "accepted";
    try {
      await sameScanner(file, identity, suite, () => {}, io);
    } catch (error) {
      reason = error.reason ?? "unexpected_error";
    }
    rows.push({
      id,
      mechanism: "simulated_metadata_real_fixture_bytes",
      code: reason === "accepted" ? 0 : 2,
      reason,
      passed:
        reason === expectedReason &&
        (reason !== "accepted" || reads > readsBefore) &&
        (reason !== "accepted" || identity.info.ctimeMs === state.ctimeMs) &&
        (reason === "accepted" || identity.info.ctimeMs === originalCtime) &&
        (reason === "accepted" || identity.info.ctimeNs === originalCtimeNs) &&
        closed >= 1 &&
        closed === opened,
      ms: Math.round(performance.now() - start),
    });
  }
  await guardCase("ctime-A-revalidated", ({ state }) => {
    state.ctimeMs++;
  });
  await guardCase(
    "ctime-B-content-changed",
    ({ state, file, bytes, initial }) => {
      state.ctimeMs++;
      const altered = Buffer.from(bytes);
      altered[0] ^= 1;
      writeFileSync(file, altered);
      state.metadata.mtimeMs = initial.mtimeMs;
      state.metadata.mtimeNs = initial.mtimeNs;
    },
    "scanner_sha256_mismatch",
  );
  for (const [letter, key] of [
    ["C", "ino"],
    ["D", "size"],
    ["E", "mtimeMs"],
  ]) {
    await guardCase(
      "ctime-" + letter + "-" + key,
      ({ state, initial }) => {
        state.ctimeMs++;
        state.metadata[key] = initial[key] + 1n;
        if (state.metadata[key] === initial[key]) {
          throw new Error("ineffective_metadata_fixture");
        }
      },
      "scanner_changed",
    );
  }
  for (const letter of ["F", "G"]) {
    await guardCase(
      "ctime-" + letter + "-replacement",
      ({ state, file, initial, bytes }) => {
        renameSync(file, file + ".original");
        writeFileSync(file, Buffer.alloc(bytes.length, 0x78));
        state.ctimeMs++;
        if (letter === "G") {
          state.metadata.mtimeMs = initial.mtimeMs;
          state.metadata.mtimeNs = initial.mtimeNs;
        }
      },
      "scanner_changed",
    );
  }
  await guardCase(
    "ctime-H-symbolic-link",
    ({ state }) => {
      state.ctimeMs++;
      state.metadata.isSymbolicLink = () => true;
    },
    "invalid_scanner_file",
  );
  await guardCase(
    "ctime-I-changes-during-read",
    ({ state, file, bytes }) => {
      state.ctimeMs++;
      state.onRead = () => {
        const altered = Buffer.from(bytes);
        altered[0] ^= 1;
        writeFileSync(file, altered);
        state.ctimeMs++;
      };
    },
    "scanner_changed",
  );
  await guardCase(
    "ctime-J-wrong-expected-hash",
    ({ state, identity }) => {
      state.ctimeMs++;
      identity.expectedSha256 = "0".repeat(64);
    },
    "scanner_sha256_mismatch",
  );
  await guardCase("ctime-K-stable", () => {});
  await guardCase(
    "metadata-mtime-nanoseconds-change",
    ({ state, initial }) => {
      state.metadata.mtimeNs = initial.mtimeNs + 1n;
    },
    "scanner_changed",
  );
  await guardCase(
    "metadata-birthtime-nanoseconds-change",
    ({ state, initial }) => {
      state.metadata.birthtimeNs = initial.birthtimeNs + 1n;
    },
    "scanner_changed",
  );
  await guardCase(
    "ctime-ACL-changed",
    ({ state }) => {
      state.ctimeMs++;
      state.fingerprint = "different-test-acl";
    },
    "scanner_changed",
  );
  await guardCase(
    "ctime-attributes-changed",
    ({ state }) => {
      state.ctimeMs++;
      state.fingerprint += ":different-attributes";
    },
    "scanner_changed",
  );
  await guardCase(
    "ctime-canonical-path-changed",
    ({ state, file }) => {
      state.ctimeMs++;
      state.canonical = file + ".alias";
    },
    "scanner_changed",
  );
  await guardCase(
    "ctime-security-coverage-changed",
    ({ state }) => {
      state.ctimeMs++;
      state.complete = false;
    },
    "scanner_changed",
  );
  // Cobertura incompleta en ambas capturas: debe bloquear incluso con el hash correcto.
  const partialFile = path.join(suite, "partial-security.bin");
  writeFileSync(partialFile, "synthetic partial security fixture\n");
  const partialDigest = createHash("sha256").update(readFileSync(partialFile)).digest("hex");
  const partialStat = await fsAsync.lstat(partialFile, { bigint: true });
  let partialCtime = partialStat.ctimeMs;
  const partialMetadata = (info) =>
    Object.assign(info, {
      ctimeMs: partialCtime,
      ctimeNs: partialCtime * 1000000n + (partialStat.ctimeNs % 1000000n),
    });
  const partialIO = {
    lstat: async (file) => partialMetadata(await fsAsync.lstat(file, { bigint: true })),
    open: async (...args) => {
      const handle = await fsAsync.open(...args);
      return {
        stat: async () => partialMetadata(await handle.stat({ bigint: true })),
        read: (...args) => handle.read(...args),
        close: () => handle.close(),
      };
    },
    realpath: fsAsync.realpath,
    security: async () => ({ fingerprint: "partial-fixture", complete: false }),
  };
  const partialIdentity = await verifyScanner(
    partialFile,
    partialDigest,
    suite,
    () => {},
    partialIO,
  );
  partialCtime++;
  let partialReason;
  try {
    await sameScanner(partialFile, partialIdentity, suite, () => {}, partialIO);
  } catch (error) {
    partialReason = error.reason;
  }
  rows.push({
    id: "ctime-unverifiable-ACL-blocked",
    code: 2,
    reason: partialReason,
    mechanism: "simulated_security_coverage",
    passed: partialReason === "scanner_security_unverifiable",
  });
  const nativeSecurity = await scannerSecurity(partialFile, suite, () => {});
  rows.push({
    id: "ctime-native-security-snapshot",
    code: 0,
    mechanism: "native_platform",
    passed: typeof nativeSecurity.fingerprint === "string",
  });
  const nativeIdentity = await verifyScanner(partialFile, partialDigest, suite, () => {});
  const nativeHandle = await fsAsync.open(partialFile, "r");
  try {
    const exactDescriptor = await nativeHandle.stat({ bigint: true });
    const exactPath = await fsAsync.lstat(partialFile, { bigint: true });
    rows.push({
      id: "native-exact-file-and-descriptor-identity",
      mechanism: "native_platform",
      code: 0,
      passed:
        typeof nativeIdentity.info.dev === "bigint" &&
        typeof nativeIdentity.info.ino === "bigint" &&
        nativeIdentity.info.dev === exactPath.dev &&
        nativeIdentity.info.ino === exactPath.ino &&
        exactDescriptor.dev === exactPath.dev &&
        exactDescriptor.ino === exactPath.ino &&
        (process.platform !== "win32" ||
          (nativeSecurity.dev === exactPath.dev && nativeSecurity.ino === exactPath.ino)),
    });
  } finally {
    await nativeHandle.close();
  }
  nativeIdentity.info.ctimeMs -= 1n; // Referencia sintética; no se altera el archivo ni su ACL.
  let nativeCtimeReason = "accepted";
  try {
    await sameScanner(partialFile, nativeIdentity, suite, () => {});
  } catch (error) {
    nativeCtimeReason = error.reason ?? "unexpected_error";
  }
  rows.push({
    id: "ctime-native-security-policy",
    mechanism: "native_security_synthetic_ctime_reference",
    code: nativeCtimeReason === "accepted" ? 0 : 2,
    reason: nativeCtimeReason,
    passed:
      nativeCtimeReason ===
      (nativeSecurity.complete ? "accepted" : "scanner_security_unverifiable"),
  });
  if (!nativeSecurity.complete) {
    rows.push({
      id: "ctime-native-full-ACL-acceptance",
      status: "not_verified",
      reason:
        process.platform === "win32"
          ? "SACL_read_not_available_without_additional_privileges"
          : "extended_ACL_not_available_in_native_Node_API",
    });
    requirementsPending.push({
      id: "ctime_full_security_coverage",
      reason:
        "Los cambios de ctime permanecen bloqueados si no puede verificarse toda la ACL; no se elevan privilegios.",
    });
  }
  const redirectParent = path.join(suite, "scanner-native-original");
  const redirectOutside = path.join(suite, "scanner-native-outside");
  mkdirSync(redirectParent);
  mkdirSync(redirectOutside);
  const redirectedFile = path.join(redirectParent, "scanner.bin");
  writeFileSync(redirectedFile, "native redirect fixture\n");
  copyFileSync(redirectedFile, path.join(redirectOutside, "scanner.bin"));
  const redirectHash = createHash("sha256").update(readFileSync(redirectedFile)).digest("hex");
  const redirectIdentity = await verifyScanner(redirectedFile, redirectHash, suite, () => {});
  renameSync(redirectParent, redirectParent + ".saved");
  let redirectCreated = false;
  try {
    symlinkSync(redirectOutside, redirectParent, process.platform === "win32" ? "junction" : "dir");
    createdLinks.push(redirectParent);
    redirectCreated = true;
  } catch (error) {
    if (!["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].includes(error.code)) {
      throw error;
    }
    rows.push({
      id: "ctime-H-native-parent-redirect",
      status: "not_verified",
      reason: "link_creation_not_permitted",
    });
  }
  if (redirectCreated) {
    let reason;
    try {
      await sameScanner(redirectedFile, redirectIdentity, suite, () => {});
    } catch (error) {
      reason = error.reason;
    }
    rows.push({
      id: "ctime-H-native-parent-redirect",
      code: 2,
      reason,
      mechanism: "native_platform",
      passed: reason === "scanner_changed",
    });
  }

  // Identidades sintéticas exactas; los bytes leídos siguen procediendo de un archivo ficticio real.
  const largeIdentityFile = path.join(suite, "large-identity.bin");
  writeFileSync(largeIdentityFile, "synthetic large identity fixture\n");
  const largeDigest = createHash("sha256").update(readFileSync(largeIdentityFile)).digest("hex");
  for (const [id, mutation, expectedReason] of [
    ["bigint-stable-above-2pow53", "none", "accepted"],
    ["bigint-adjacent-descriptor-ino", "descriptor-ino", "scanner_changed"],
    ["bigint-adjacent-descriptor-dev", "descriptor-dev", "scanner_changed"],
    ["bigint-adjacent-path-replacement", "path-ino", "scanner_changed"],
    ["bigint-native-binding-mismatch", "native-ino", "scanner_security_unverifiable"],
    ["bigint-number-identity-rejected", "number", "scanner_security_unverifiable"],
  ]) {
    const base = 2n ** 53n + 3n;
    let changed = false;
    let opens = 0,
      closes = 0;
    const identityFields = (info, descriptor = false) =>
      Object.assign(info, {
        dev: base + 12n + (changed && descriptor && mutation === "descriptor-dev" ? 1n : 0n),
        // Literal Number inválido de prueba; no se convierte ningún identificador nativo.
        ino:
          changed && mutation === "number"
            ? 9007199254740992
            : base +
              (changed && ((descriptor && mutation === "descriptor-ino") || mutation === "path-ino")
                ? 1n
                : 0n),
      });
    const io = {
      lstat: async (file) => identityFields(await fsAsync.lstat(file, { bigint: true })),
      realpath: fsAsync.realpath,
      security: async () => ({
        fingerprint: "synthetic-acl",
        complete: true,
        dev: base + 12n,
        ino: base + (changed && ["native-ino", "path-ino"].includes(mutation) ? 1n : 0n),
      }),
      open: async (...args) => {
        const handle = await fsAsync.open(...args);
        opens++;
        return {
          stat: async (options) => {
            if (options?.bigint !== true) {
              throw new Error("exact_stat_required");
            }
            return identityFields(await handle.stat(options), true);
          },
          read: (...args) => handle.read(...args),
          close: async () => {
            closes++;
            await handle.close();
          },
        };
      },
    };
    const identity = await verifyScanner(largeIdentityFile, largeDigest, suite, () => {}, io);
    changed = true;
    let reason = "accepted";
    try {
      await sameScanner(largeIdentityFile, identity, suite, () => {}, io);
    } catch (error) {
      reason = error.reason ?? "unexpected_error";
    }
    rows.push({
      id,
      mechanism: "synthetic_bigint_identity_real_fixture_bytes",
      code: reason === "accepted" ? 0 : 2,
      reason,
      passed:
        reason === expectedReason &&
        identity.info.dev === base + 12n &&
        identity.info.ino === base &&
        typeof identity.info.ino === "bigint" &&
        opens === closes,
    });
  }

  // La misma revalidación real de bytes se combina con metadatos de carrera controlados.
  for (const [id, invalidConfig, ctimeChange, unexpectedGuard, expectedReason] of [
    ["explicit-A-invalid-stable", true, false, false, "scanner_diagnostic"],
    ["explicit-B-invalid-unverifiable", true, true, false, "scanner_security_unverifiable"],
    ["explicit-C-valid-stable", false, false, false, "accepted"],
    ["explicit-D-valid-unverifiable", false, true, false, "scanner_security_unverifiable"],
    ["explicit-D-unexpected-guard-error", false, false, true, "scanner_security_unverifiable"],
  ]) {
    const identity = await verifyScanner(partialFile, partialDigest, suite, () => {}, partialIO);
    let verificationCalls = 0;
    let executionCalls = 0;
    let reason = "accepted";
    let details;
    try {
      await checkedScannerExecution(
        partialFile,
        ["stdin"],
        {},
        async () => {
          verificationCalls++;
          await sameScanner(partialFile, identity, suite, () => {}, partialIO);
          if (unexpectedGuard && verificationCalls === 2) {
            throw new Error(value);
          }
        },
        async () => {
          executionCalls++;
          if (ctimeChange) {
            partialCtime++;
          }
          return invalidConfig ? response(1, "", "synthetic configuration failure") : response(0);
        },
      );
    } catch (error) {
      reason = error.reason ?? "unexpected_error";
      details = error.details;
    }
    rows.push({
      id,
      mechanism: "simulated_execution_and_security_metadata",
      code: reason === "accepted" ? 0 : 2,
      reason,
      details,
      passed:
        reason === expectedReason &&
        verificationCalls === 2 &&
        executionCalls === 1 &&
        (reason === "accepted" ||
          (details?.execution.exitCode === (invalidConfig ? 1 : 0) &&
            details.execution.reason === (invalidConfig ? "scanner_diagnostic" : null) &&
            details.execution.diagnosticPresent === invalidConfig &&
            details.integrity.verified === !(ctimeChange || unexpectedGuard))) &&
        safe(JSON.stringify(details ?? {})),
    });
  }

  if (realReady) {
    const a = repo("A-clean");
    commit(a, "test: clean initial fixture");
    const realPreflight = await check("A-clean", a, 0, "index_recheck", "clean");
    if (realPreflight.code !== 0) {
      throw new Error("real_scanner_preflight_failed");
    }
    rows.push({
      id: "real-fixed-canary-specific-rule",
      code: 0,
      mechanism: "real_betterleaks",
      passed: realSelftests.some(
        (item) =>
          item.phase === "selftest_positive" &&
          item.code === 10 &&
          item.fixedInput &&
          item.expectedRule &&
          item.count > 0 &&
          item.redacted,
      ),
    });
    rows.push({
      id: "real-fixed-canary-clean-control",
      code: 0,
      mechanism: "real_betterleaks",
      passed: realSelftests.some(
        (item) => item.phase === "selftest_clean" && item.code === 0 && item.count === 0,
      ),
    });
    const excludedInput = Buffer.from(
      'api_key = "' + "0123456789abcdef".repeat(5) + "dead" + "0123456789ab" + '"\n',
    );
    await check(
      "real-excluded-canary-cannot-attest",
      a,
      2,
      "selftest_positive",
      "canary_not_detected",
      {},
      (file, args, options) =>
        traced(
          file,
          args,
          file === betterleaks && options.phase === "selftest_positive"
            ? { ...options, input: excludedInput }
            : options,
        ),
    );
    await check("A-empty-index", repo("A-empty-index", null), 0, "index_recheck", "clean");
    await check("A-empty-file", repo("A-empty-file", Buffer.alloc(0)), 0, "index_recheck", "clean");
    const b = repo("B-secret", fixture);
    await check("B-secret", b, 1, "index_recheck", "findings");
    await check(
      "B-no-final-newline",
      repo("B-no-newline", fixture.subarray(0, -1)),
      1,
      "index_recheck",
      "findings",
    );
    const c = repo("C-ignored");
    write(c, ".gitignore", ".env.local\n");
    write(c, ".env.local", fixture);
    add(c, ".gitignore");
    await check("C-ignored-env", c, 0, "index_recheck", "clean");
    const d = repo("D-index-secret", fixture);
    write(d, "fixture.txt", clean);
    await check("D-index-secret-worktree-clean", d, 1, "index_recheck", "findings");
    const e = repo("E-index-clean");
    write(e, "fixture.txt", fixture);
    await check("E-index-clean-worktree-secret", e, 0, "index_recheck", "clean");
    const f = repo("F-negative-diff", fixture);
    write(f, ".gitattributes", "fixture.txt -diff\n");
    add(f, ".gitattributes");
    await check("F-negative-diff", f, 1, "index_recheck", "findings");
    native("F-native-miss-reproduced", f, 0);
    const invalid = path.join(suite, "G-invalid");
    mkdirSync(invalid);
    await check("G-invalid-repository", invalid, 2, "repository", "invalid_repository_layout");
    await check(
      "G-relative-target-rejected",
      "relative-target",
      2,
      "repository",
      "invalid_options",
    );
    await check("H-unavailable-scanner", a, 2, "integrity", "unavailable", {
      betterleaks: path.join(suite, "missing-scanner.exe"),
    });
    await check("H-relative-scanner-rejected", a, 2, "repository", "invalid_options", {
      betterleaks: "betterleaks",
    });
    await check("I-unavailable-git", a, 2, "repository", "unavailable", {
      git: path.join(suite, "missing-git.exe"),
    });
    const missing = repo("I-missing-blob", null);
    index(missing, "100644", "1".repeat(40), "missing.txt");
    await check("I-missing-object", missing, 2, "metadata", "invalid_blob_metadata");
    for (const [id, reason, alter] of [
      ["I-truncated-blob", "incomplete_blob", (data) => data.subarray(0, -1)],
      [
        "I-corrupted-blob",
        "blob_hash_mismatch",
        (data) => {
          const changed = Buffer.from(data);
          changed[0] ^= 1;
          return changed;
        },
      ],
    ]) {
      await check(id, a, 2, "blob", reason, {}, async (file, args, options) => {
        const output = await traced(file, args, options);
        return args.includes("blob") ? { ...output, stdout: alter(output.stdout) } : output;
      });
    }
    await check("I-real-git-read-failure", a, 2, "blob", "git_error", {}, (file, args, options) =>
      args.includes("blob")
        ? traced(file, [...args.slice(0, -1), "0".repeat(40)], options)
        : traced(file, args, options),
    );
    await check(
      "I-incomplete-index",
      a,
      2,
      "index",
      "incomplete_index",
      {},
      async (file, args, options) => {
        const output = await traced(file, args, options);
        return args.includes("ls-files")
          ? { ...output, stdout: output.stdout.subarray(0, -1) }
          : output;
      },
    );
    const j = repo("J-special-paths", null);
    for (const name of [
      "space name.txt",
      "canci\u00f3n-\u96ea.txt",
      "-[x]&$;quote'.txt",
      "\u96ea (\u00f1) & $; [x] '.txt",
    ]) {
      index(j, "100644", blob(j, fixture), name);
    }
    const namesResult = await check("J-special-paths", j, 1, "index_recheck", "findings");
    rows.at(-1).passed &&= namesResult.entries === 4 && namesResult.blobs === 1;
    const k = repo("K-renamed-deleted");
    write(k, "deleted.txt", fixture);
    add(k, "deleted.txt");
    commit(k, "test: rename and deletion");
    git(k, ["mv", "--", "fixture.txt", "renamed.txt"]);
    git(k, ["rm", "-q", "--", "deleted.txt"]);
    await check("K-renamed-clean-deleted-secret", k, 0, "index_recheck", "clean");
    write(k, "renamed.txt", fixture);
    add(k, "renamed.txt");
    await check("K-renamed-secret", k, 1, "index_recheck", "findings");
    const l = repo("L-conflict", null);
    for (const [stage, data] of [
      [1, clean],
      [2, fixture],
      [3, clean],
    ]) {
      index(l, "100644", blob(l, data), "conflict.txt", stage);
    }
    await check("L-unmerged", l, 2, "index", "unmerged_index");
    for (const [id, mode, data] of [
      ["M-symlink", "120000", Buffer.from("absent-target")],
      ["M-executable", "100755", clean],
    ]) {
      const target = repo(id, null);
      index(target, mode, blob(target, data), "entry");
      await check(
        id,
        target,
        mode === "100755" ? 0 : 2,
        mode === "100755" ? "index_recheck" : "index",
        mode === "100755" ? "clean" : "unsupported_index_mode",
      );
    }
    const submodule = repo("M-submodule", null);
    index(submodule, "160000", git(a, ["rev-parse", "HEAD"]).toString().trim(), "module");
    await check("M-submodule", submodule, 2, "index", "unsupported_index_mode");
    for (const [id, data, phase, reason] of [
      ["N-binary", Buffer.concat([Buffer.from([0]), fixture]), "blob", "unsupported_binary"],
      ["N-invalid-utf8", Buffer.from([0xc3, 0x28]), "blob", "unsupported_encoding"],
      ["N-over-limit", Buffer.alloc(1024 * 1024 + 1, 0x61), "metadata", "blob_size_limit"],
    ]) {
      await check(id, repo(id, data), 2, phase, reason);
    }
    await check(
      "N-exact-limit-clean",
      repo("N-limit-clean", Buffer.alloc(1024 * 1024, 0x61)),
      0,
      "index_recheck",
      "clean",
    );
    await check(
      "N-exact-limit-secret",
      repo(
        "N-limit-secret",
        Buffer.concat([Buffer.alloc(1024 * 1024 - fixture.length, 0x20), fixture]),
      ),
      1,
      "index_recheck",
      "findings",
    );
    await check(
      "N-large-text-secret",
      repo(
        "N-large-secret",
        Buffer.concat([Buffer.from("// ordinary text\n".repeat(30000)), fixture]),
      ),
      1,
      "index_recheck",
      "findings",
    );

    const nativeFinding = scannerResult(fixture);
    let fingerprints;
    try {
      fingerprints = JSON.parse(nativeFinding.stdout.toString()).map((item) => item.Fingerprint);
    } catch {
      throw new Error("Native fixture control failed");
    }
    if (nativeFinding.status !== 1 || !fingerprints.length || !safe(nativeFinding.stdout)) {
      throw new Error("Native fixture control failed");
    }
    for (const name of [".betterleaksignore", ".gitleaksignore"]) {
      const target = repo("exclusion-" + name.slice(1), fixture);
      write(target, name, fingerprints.join("\n") + "\n");
      const nativeStart = performance.now();
      const nativeOutput = scannerResult(fixture, target);
      rows.push({
        id: "native-exclusion-" + name,
        code: nativeOutput.status,
        passed:
          nativeOutput.status === 0 &&
          nativeOutput.stderr.length === 0 &&
          safe(nativeOutput.stdout),
        ms: Math.round(performance.now() - nativeStart),
      });
      await check("protected-exclusion-" + name, target, 1, "index_recheck", "findings");
    }
    for (const tag of ["betterleaks:allow", "gitleaks:allow"]) {
      const data = Buffer.from(fixture.toString().trimEnd() + " # " + tag + "\n");
      const nativeStart = performance.now();
      const nativeOutput = scannerResult(data);
      rows.push({
        id: "native-comment-" + tag,
        code: nativeOutput.status,
        passed:
          nativeOutput.status === 0 &&
          nativeOutput.stderr.length === 0 &&
          safe(nativeOutput.stdout),
        ms: Math.round(performance.now() - nativeStart),
      });
      await check(
        "protected-comment-" + tag,
        repo("comment-" + tag.replace(":", "-"), data),
        1,
        "index_recheck",
        "findings",
      );
    }
    const poisoned = repo("poisoned-config", fixture);
    write(poisoned, ".betterleaks.toml", "not valid toml [\n");
    write(poisoned, ".gitleaks.toml", "not valid toml [\n");
    const savedConfig = process.env.BETTERLEAKS_CONFIG;
    const savedInline = process.env.GITLEAKS_CONFIG_TOML;
    try {
      process.env.BETTERLEAKS_CONFIG = path.join(suite, "missing-config.toml");
      process.env.GITLEAKS_CONFIG_TOML = "not valid toml [";
      await check("external-config-not-inherited", poisoned, 1, "index_recheck", "findings");
    } finally {
      for (const [key, saved] of [
        ["BETTERLEAKS_CONFIG", savedConfig],
        ["GITLEAKS_CONFIG_TOML", savedInline],
      ]) {
        if (saved === undefined) {
          delete process.env[key];
        } else {
          process.env[key] = saved;
        }
      }
    }
    const configError = await check(
      "explicit-config-error",
      a,
      2,
      "scanner",
      ["scanner_diagnostic", "scanner_security_unverifiable"],
      {},
      (file, args, options) =>
        traced(
          file,
          args[0] === "stdin" && options.phase === "scanner"
            ? [...args, "--config", path.join(suite, "absent-config.toml")]
            : args,
          options,
        ),
    );
    const configDetails = configError.failureDetails;
    rows.at(-1).passed &&=
      configDetails?.execution.exitCode === 1 &&
      configDetails.execution.reason === "scanner_diagnostic" &&
      configDetails.execution.diagnosticPresent === true &&
      (configDetails.integrity.verified
        ? configError.reason === "scanner_diagnostic" && configDetails.integrity.reason === null
        : configError.reason === "scanner_security_unverifiable" &&
          configDetails.integrity.reason === "scanner_security_unverifiable");
    rows.at(-1).failureDetails = configDetails;
    await check(
      "wrong-version",
      a,
      2,
      "version",
      "wrong_scanner_version",
      {},
      (file, args, options) =>
        args[0] === "version"
          ? Promise.resolve(response(0, "0.0.0\n"))
          : traced(file, args, options),
    );

    for (const [id, output, reason] of [
      ["invalid-empty-output", response(0, ""), "invalid_scanner_report"],
      ["invalid-truncated-json", response(0, "["), "invalid_scanner_report"],
      ["invalid-object-json", response(0, "{}"), "invalid_scanner_report"],
      ["invalid-empty-finding", response(10, "[{}]"), "invalid_scanner_report"],
      ["invalid-nested-array", response(10, "[[]]"), "invalid_scanner_report"],
      ["invalid-null-finding", response(10, "[null]"), "invalid_scanner_report"],
      ["invalid-empty-findings-exit", response(10, "[]"), "scanner_exit_mismatch"],
      ["invalid-unexpected-exit", response(7, "[]"), "scanner_error"],
      ["error-containing-fake", response(1, value, value), "scanner_diagnostic"],
      ["incomplete-stdin-ack", { ...response(0), inputComplete: false }, "incomplete_input"],
      ["incomplete-stdout", { ...response(0), outputComplete: false }, "incomplete_output"],
    ]) {
      await check(id, a, 2, "scanner", reason, {}, (file, args, options) =>
        args[0] === "stdin" && options.phase === "scanner"
          ? Promise.resolve(output)
          : traced(file, args, options),
      );
    }
    const badFinding = JSON.parse(nativeFinding.stdout.toString());
    badFinding[0].Secret = value;
    await check(
      "unredacted-finding-rejected",
      a,
      2,
      "scanner",
      "invalid_scanner_report",
      {},
      (file, args, options) =>
        args[0] === "stdin" && options.phase === "scanner"
          ? Promise.resolve(response(10, JSON.stringify(badFinding)))
          : traced(file, args, options),
    );
    await check(
      "thrown-secret-error",
      a,
      2,
      "scanner",
      "internal_error",
      {},
      async (file, args, options) => {
        if (args[0] === "stdin" && options.phase === "scanner") {
          throw new Error(value);
        }
        return traced(file, args, options);
      },
    );
    await check("scanner-timeout", a, 2, "selftest_positive", "timeout", { scanTimeoutMs: 1 });
    const controller = new AbortController();
    await check(
      "scanner-interrupted",
      a,
      2,
      "scanner",
      "interrupted",
      { signal: controller.signal },
      async (file, args, options) => {
        if (args[0] === "stdin" && options.phase === "scanner") {
          setTimeout(() => controller.abort(), 1);
        }
        return traced(file, args, options);
      },
    );
    await check("total-timeout", a, 2, "repository", "timeout", { totalTimeoutMs: 1 });
    let reads = 0;
    await check(
      "index-changed",
      a,
      2,
      "index_recheck",
      "index_changed",
      {},
      async (file, args, options) => {
        if (args.includes("ls-files") && ++reads === 2) {
          return response(0, "");
        }
        return traced(file, args, options);
      },
    );

    // Copias idénticas en fixtures: la CLI nunca se invoca desde el proyecto real.
    function fixtureScript(target) {
      const relative = path.relative(suite, target);
      if (!relative || relative.split(path.sep)[0] === ".." || path.isAbsolute(relative)) {
        throw new Error("Unsafe CLI fixture");
      }
      const scripts = path.join(target, "scripts", "security");
      mkdirSync(scripts, { recursive: true });
      mkdirSync(path.join(target, "security"), { recursive: true });
      const script = path.join(scripts, "scan-secrets.mjs");
      copyFileSync(sourceFile, script);
      writeFileSync(
        path.join(target, "security", "approved-binaries.json"),
        JSON.stringify(reviewed, null, 2) + "\n",
      );
      const project = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
      writeFileSync(
        path.join(target, "package.json"),
        JSON.stringify({
          private: true,
          scripts: { "security:scan": project.scripts["security:scan"] },
        }),
      );
      return script;
    }
    async function cli(id, script, target, code, reason, cwd = target, args) {
      const start = performance.now();
      const output = raw(
        process.execPath,
        args ?? [script, "--betterleaks", betterleaks],
        undefined,
        cwd,
      );
      let result;
      try {
        result = JSON.parse(output.stdout.toString());
      } catch {}
      const phase = ["clean", "findings"].includes(reason)
        ? "index_recheck"
        : ["git_error", "invalid_repository_layout"].includes(reason)
          ? "repository"
          : "configuration";
      rows.push({
        id,
        code: output.status,
        reason: result?.reason,
        passed:
          !output.error &&
          output.status === code &&
          result?.code === code &&
          result.reason === reason &&
          result.phase === phase &&
          output.stdout.toString().trim().split("\n").length === 1 &&
          output.stderr.length === 0 &&
          safe(output.stdout) &&
          safe(output.stderr),
        ms: Math.round(performance.now() - start),
      });
    }
    const script = fixtureScript(a);
    const secretScript = fixtureScript(b);
    const invalidScript = fixtureScript(invalid);
    await cli("CLI-0", script, a, 0, "clean");
    await cli("CLI-1", secretScript, b, 1, "findings");
    await cli("CLI-2", invalidScript, invalid, 2, "invalid_repository_layout");
    await cli("CLI-no-arguments", script, a, 2, "invalid_cli_options", a, [script]);
    await cli("CLI-relative-path", "./scripts/security/scan-secrets.mjs", a, 0, "clean");
    // Se conserva .. en el argumento entregado al proceso; join/resolve lo eliminarían.
    const alternativePath =
      a +
      path.sep +
      ".." +
      path.sep +
      path.basename(a) +
      path.sep +
      "scripts" +
      path.sep +
      "security" +
      path.sep +
      "scan-secrets.mjs";
    const differentStrings = alternativePath !== script;
    const sameRealPath = realpathSync.native(alternativePath) === realpathSync.native(script);
    const indexBeforeAlternative = createHash("sha256")
      .update(readFileSync(path.join(a, ".git", "index")))
      .digest("hex");
    const pidFile = path.join(suite, "alternative-pid.json");
    const releaseFile = path.join(suite, "alternative-release");
    const preload = path.join(suite, "alternative-observer.mjs");
    writeFileSync(
      preload,
      "import fs from 'node:fs';fs.writeFileSync(" +
        JSON.stringify(pidFile) +
        ",JSON.stringify({pid:process.pid}));const end=Date.now()+12000;while(!fs.existsSync(" +
        JSON.stringify(releaseFile) +
        ")){if(Date.now()>end)throw Error('observer_timeout');" +
        "await new Promise(r=>setTimeout(r,20));}",
    );
    const alternativeRun = execute(
      process.execPath,
      ["--import", pathToFileURL(preload).href, alternativePath, "--betterleaks", betterleaks],
      {
        cwd: a,
        env: { ...environment(suite), BETTERLEAKS_SHA256: configuredSha256 },
        timeoutMs: 20000,
        cap: 4 * 1024 * 1024,
      },
    );
    let observedArgument = { verified: false, receivedRaw: false };
    try {
      const end = performance.now() + 5000;
      while (!existsSync(pidFile) && performance.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const pid = JSON.parse(readFileSync(pidFile, "utf8")).pid;
      if (!Number.isSafeInteger(pid) || pid < 1) {
        throw new Error("invalid_observer_pid");
      }
      if (process.platform === "win32") {
        const powershell = path.join(
          process.env.SystemRoot,
          "System32",
          "WindowsPowerShell",
          "v1.0",
          "powershell.exe",
        );
        const info = lstatSync(powershell);
        if (
          !info.isFile() ||
          info.isSymbolicLink() ||
          path.relative(powershell, realpathSync.native(powershell)) !== ""
        ) {
          throw new Error("unverified_native_reader");
        }
        const reader = path.join(suite, "read-native-argument.ps1");
        writeFileSync(
          reader,
          "param([int]$TaskProcessId,[string]$TaskRawPath)\n" +
            "$ErrorActionPreference='Stop'\ntry {\n" +
            "$line=(Get-CimInstance Win32_Process -Filter ('ProcessId = '+$TaskProcessId) -Property CommandLine).CommandLine\n" +
            "[PSCustomObject]@{verified=([bool]$line);receivedRaw=([bool]$line -and $line.Contains($TaskRawPath))}|ConvertTo-Json -Compress\n" +
            '} catch { Write-Output \'{"verified":false,"receivedRaw":false}\';exit 2 }\n',
        );
        const observed = await execute(
          powershell,
          ["-NoProfile", "-NonInteractive", "-File", reader, String(pid), alternativePath],
          { cwd: suite, env: environment(suite), timeoutMs: 6000, cap: 65536 },
        );
        if (observed.status === 0 && !observed.failure) {
          observedArgument = JSON.parse(observed.stdout.toString());
        }
      } else if (process.platform === "linux") {
        const argumentsReceived = readFileSync(path.join("/proc", String(pid), "cmdline"))
          .toString()
          .split("\0");
        observedArgument = {
          verified: true,
          receivedRaw: argumentsReceived.includes(alternativePath),
        };
      }
    } catch {
      observedArgument = { verified: false, receivedRaw: false };
    } finally {
      writeFileSync(releaseFile, "release");
    }
    const alternativeOutput = await alternativeRun;
    let alternativeResult;
    try {
      alternativeResult = JSON.parse(alternativeOutput.stdout.toString());
    } catch {}
    const indexUnchanged =
      indexBeforeAlternative ===
      createHash("sha256")
        .update(readFileSync(path.join(a, ".git", "index")))
        .digest("hex");
    rows.push({
      id: "CLI-equivalent-path",
      mechanism: "real_betterleaks_native_process",
      code: alternativeOutput.status,
      reason: alternativeResult?.reason,
      differentStrings,
      sameRealPath,
      indexUnchanged,
      passed:
        differentStrings &&
        sameRealPath &&
        indexUnchanged &&
        alternativeOutput.status === 0 &&
        !alternativeOutput.failure &&
        alternativeOutput.stderr.length === 0 &&
        alternativeResult?.code === 0 &&
        alternativeResult.reason === "clean" &&
        alternativeResult.phase === "index_recheck" &&
        safe(alternativeOutput.stdout) &&
        alternativeOutput.stdout.toString().trim().split("\n").length === 1,
    });
    rows.push({
      id: "CLI-equivalent-native-argument",
      ...observedArgument,
      status: !observedArgument.verified
        ? "not_verified"
        : observedArgument.receivedRaw
          ? "passed"
          : "failed",
      reason: !observedArgument.verified ? "native_argument_observation_unavailable" : undefined,
    });
    const alias = path.join(path.dirname(script), "cli-test-alias-" + Date.now() + ".mjs");
    try {
      linkSync(script, alias);
      await cli("CLI-hard-link", alias, a, 0, "clean");
    } finally {
      if (lstatSync(alias, { throwIfNoEntry: false })) {
        unlinkSync(alias);
      }
    }
    if (process.platform === "win32") {
      await cli("CLI-case-equivalent", script.toLowerCase(), a, 0, "clean");
      await cli(
        "CLI-short-parent-path",
        path.join(
          os.tmpdir(),
          path.basename(suite),
          path.basename(a),
          "scripts",
          "security",
          "scan-secrets.mjs",
        ),
        a,
        0,
        "clean",
      );
    }
    const junction = path.join(suite, "module-link");
    try {
      symlinkSync(
        path.dirname(secretScript),
        junction,
        process.platform === "win32" ? "junction" : "dir",
      );
      await cli("CLI-directory-link", path.join(junction, "scan-secrets.mjs"), b, 1, "findings");
    } catch {
      limitations.push({
        id: "CLI-directory-link",
        status: "not_verified",
        reason: "link_unavailable",
      });
    } finally {
      if (lstatSync(junction, { throwIfNoEntry: false })?.isSymbolicLink()) {
        if (process.platform === "win32") {
          rmdirSync(junction);
        } else {
          unlinkSync(junction);
        }
      }
    }

    // ICO ficticio de 1x1: contenedor, DIB mínimo y píxeles generados para esta prueba.
    const icon = Buffer.alloc(70);
    icon.writeUInt16LE(1, 2);
    icon.writeUInt16LE(1, 4);
    icon[6] = 1;
    icon[7] = 1;
    icon.writeUInt16LE(1, 10);
    icon.writeUInt16LE(32, 12);
    icon.writeUInt32LE(48, 14);
    icon.writeUInt32LE(22, 18);
    icon.writeUInt32LE(40, 22);
    icon.writeInt32LE(1, 26);
    icon.writeInt32LE(2, 30);
    icon.writeUInt16LE(1, 34);
    icon.writeUInt16LE(32, 36);
    icon.writeUInt32LE(4, 42);
    const binaryRepo = repo("binary-policy", null);
    write(binaryRepo, "asset.ico", icon);
    add(binaryRepo, "asset.ico");
    const approved = {
      path: "asset.ico",
      blob: blob(binaryRepo, icon),
      sha256: createHash("sha256").update(icon).digest("hex"),
      reason: "Autorizacion exclusiva de un ICO ficticio de pruebas.",
      type: "image/x-icon",
    };
    const allowed = await check(
      "binary-approved-exact",
      binaryRepo,
      0,
      "index_recheck",
      "clean_with_approved_binaries",
      { binaryApprovals: [approved] },
    );
    rows.at(-1).passed &&=
      allowed.approvedBinaryFiles === 1 && allowed.approvedBinaryBlobs === 1 && allowed.blobs === 0;
    await check("binary-known-unapproved", binaryRepo, 2, "binary_policy", "binary_not_approved");
    const altered = Buffer.from(icon);
    altered[62] = 255;
    write(binaryRepo, "asset.ico", altered);
    add(binaryRepo, "asset.ico");
    await check("binary-modified-content", binaryRepo, 2, "binary_policy", "binary_not_approved", {
      binaryApprovals: [approved],
    });
    await check(
      "binary-blob-match-sha-mismatch",
      binaryRepo,
      2,
      "binary_policy",
      "binary_not_approved",
      { binaryApprovals: [{ ...approved, blob: blob(binaryRepo, altered) }] },
    );
    await check(
      "binary-sha-match-blob-mismatch",
      binaryRepo,
      2,
      "binary_policy",
      "binary_not_approved",
      {
        binaryApprovals: [
          {
            ...approved,
            sha256: createHash("sha256").update(altered).digest("hex"),
          },
        ],
      },
    );
    write(binaryRepo, "asset.ico", icon);
    add(binaryRepo, "asset.ico");
    write(binaryRepo, "copy.ico", icon);
    add(binaryRepo, "copy.ico");
    await check(
      "binary-same-blob-other-path",
      binaryRepo,
      2,
      "binary_policy",
      "binary_not_approved",
      {
        binaryApprovals: [approved],
      },
    );
    git(binaryRepo, ["update-index", "--force-remove", "--", "copy.ico"]);
    const unknownBinary = repo("binary-unknown", null);
    write(unknownBinary, "unknown.bin", Buffer.from([0, 1, 2, 3]));
    add(unknownBinary, "unknown.bin");
    await check("binary-unknown", unknownBinary, 2, "blob", "unsupported_binary");
    const falseImage = repo("binary-false-image", null);
    const unexpected = Buffer.from([0, 9, 8, 7]);
    write(falseImage, "image.ico", unexpected);
    add(falseImage, "image.ico");
    const falseApproval = {
      ...approved,
      path: "image.ico",
      blob: blob(falseImage, unexpected),
      sha256: createHash("sha256").update(unexpected).digest("hex"),
    };
    await check("binary-extension-is-not-type", falseImage, 2, "blob", "unsupported_binary", {
      binaryApprovals: [falseApproval],
    });
    const misleading = repo("binary-misleading-config", null);
    write(misleading, "settings.ico", fixture);
    add(misleading, "settings.ico");
    const textApproval = {
      ...approved,
      path: "settings.ico",
      blob: blob(misleading, fixture),
      sha256: createHash("sha256").update(fixture).digest("hex"),
    };
    await check("binary-approval-cannot-skip-text", misleading, 1, "index_recheck", "findings", {
      binaryApprovals: [textApproval],
    });
    write(misleading, ".gitattributes", "settings.ico -diff\n");
    add(misleading, ".gitattributes");
    await check(
      "binary-misleading-config-negative-diff",
      misleading,
      1,
      "index_recheck",
      "findings",
      {
        binaryApprovals: [textApproval],
      },
    );
    write(binaryRepo, "settings.png", fixture);
    add(binaryRepo, "settings.png");
    await check(
      "binary-approval-does-not-skip-other-files",
      binaryRepo,
      1,
      "index_recheck",
      "findings",
      { binaryApprovals: [approved] },
    );
    for (const [id, records] of [
      ["binary-wrong-expected-type", [{ ...approved, type: "application/octet-stream" }]],
      ["binary-empty-reason", [{ ...approved, reason: " " }]],
      ["binary-wildcard-path", [{ ...approved, path: "*.ico" }]],
      ["binary-duplicate-path", [approved, approved]],
    ]) {
      await check(id, binaryRepo, 2, "repository", "invalid_binary_approvals", {
        binaryApprovals: records,
      });
    }

    const childDirectory = path.join(a, "child");
    mkdirSync(childDirectory);
    await check(
      "nested-directory-not-repo-root",
      childDirectory,
      2,
      "repository",
      "invalid_repository_layout",
    );
    const alternative = repo("alternate-object-store");
    mkdirSync(path.join(alternative, ".git", "objects", "info"), { recursive: true });
    writeFileSync(path.join(alternative, ".git", "objects", "info", "alternates"), "");
    await check(
      "alternate-object-store-rejected",
      alternative,
      2,
      "repository",
      "unsupported_object_store",
    );
    const npmStart = performance.now();
    const npmCli = process.env.npm_execpath;
    if (npmCli && path.isAbsolute(npmCli)) {
      const npmOutput = raw(process.execPath, [
        npmCli,
        "--prefix",
        a,
        "run",
        "security:scan",
        "--",
        "--betterleaks",
        betterleaks,
      ]);
      const jsonLines = npmOutput.stdout
        .toString()
        .split(/\r?\n/)
        .filter((line) => line.startsWith("{"));
      let npmResult;
      try {
        npmResult = JSON.parse(jsonLines[0]);
      } catch {}
      rows.push({
        id: "npm-manual-script-temporary-repo",
        code: npmOutput.status,
        passed:
          npmOutput.status === 0 &&
          !npmOutput.error &&
          jsonLines.length === 1 &&
          npmResult?.code === 0 &&
          npmResult.reason === "clean" &&
          safe(npmOutput.stdout) &&
          safe(npmOutput.stderr),
        ms: Math.round(performance.now() - npmStart),
      });
    } else {
      limitations.push({
        id: "npm-manual-script-temporary-repo",
        status: "not_verified",
        reason: "run_tests_using_npm",
      });
    }
  } else {
    for (const id of [
      "real-fixed-canary-specific-rule",
      "real-fixed-canary-clean-control",
      "real-excluded-canary-cannot-attest",
      "A-clean",
      "A-empty-index",
      "A-empty-file",
      "B-secret",
      "B-no-final-newline",
      "C-ignored-env",
      "D-index-secret-worktree-clean",
      "E-index-clean-worktree-secret",
      "F-negative-diff",
      "F-native-miss-reproduced",
      "G-invalid-repository",
      "G-relative-target-rejected",
      "H-unavailable-scanner",
      "H-relative-scanner-rejected",
      "I-unavailable-git",
      "I-missing-object",
      "I-truncated-blob",
      "I-corrupted-blob",
      "I-real-git-read-failure",
      "I-incomplete-index",
      "J-special-paths",
      "K-renamed-clean-deleted-secret",
      "K-renamed-secret",
      "L-unmerged",
      "M-symlink",
      "M-executable",
      "M-submodule",
      "N-binary",
      "N-invalid-utf8",
      "N-over-limit",
      "N-exact-limit-clean",
      "N-exact-limit-secret",
      "N-large-text-secret",
      "native-exclusion-.betterleaksignore",
      "protected-exclusion-.betterleaksignore",
      "native-exclusion-.gitleaksignore",
      "protected-exclusion-.gitleaksignore",
      "native-comment-betterleaks:allow",
      "protected-comment-betterleaks:allow",
      "native-comment-gitleaks:allow",
      "protected-comment-gitleaks:allow",
      "external-config-not-inherited",
      "explicit-config-error",
      "wrong-version",
      "invalid-empty-output",
      "invalid-truncated-json",
      "invalid-object-json",
      "invalid-empty-finding",
      "invalid-nested-array",
      "invalid-null-finding",
      "invalid-empty-findings-exit",
      "invalid-unexpected-exit",
      "error-containing-fake",
      "incomplete-stdin-ack",
      "incomplete-stdout",
      "unredacted-finding-rejected",
      "thrown-secret-error",
      "scanner-timeout",
      "scanner-interrupted",
      "total-timeout",
      "index-changed",
      "CLI-0",
      "CLI-1",
      "CLI-2",
      "CLI-no-arguments",
      "CLI-relative-path",
      "CLI-equivalent-path",
      "CLI-equivalent-native-argument",
      "CLI-hard-link",
      "CLI-case-equivalent",
      "CLI-short-parent-path",
      "CLI-directory-link",
      "binary-approved-exact",
      "binary-known-unapproved",
      "binary-modified-content",
      "binary-blob-match-sha-mismatch",
      "binary-sha-match-blob-mismatch",
      "binary-same-blob-other-path",
      "binary-unknown",
      "binary-extension-is-not-type",
      "binary-approval-cannot-skip-text",
      "binary-misleading-config-negative-diff",
      "binary-approval-does-not-skip-other-files",
      "binary-wrong-expected-type",
      "binary-empty-reason",
      "binary-wildcard-path",
      "binary-duplicate-path",
      "nested-directory-not-repo-root",
      "alternate-object-store-rejected",
      "npm-manual-script-temporary-repo",
    ]) {
      rows.push({
        id,
        status: "not_executed",
        reason: "verified_betterleaks_configuration_required",
      });
    }
    requirementsPending.push({
      id: "official_betterleaks_sha256",
      reason:
        "Configurar BETTERLEAKS_BIN y BETTERLEAKS_SHA256, tras verificar la distribución oficial.",
    });
  }

  for (const [id, args, options, expected] of [
    [
      "process-nonzero",
      ["-e", "process.stdin.resume();process.stdin.on('end',()=>process.exit(7))"],
      {},
      [7],
    ],
    ["process-timeout", ["-e", "setInterval(()=>{},1000)"], { timeoutMs: 50 }, ["timeout"]],
    [
      "process-output-limit",
      ["-e", "process.stdout.write('x'.repeat(10000));setInterval(()=>{},1000)"],
      { cap: 128 },
      ["output_limit"],
    ],
    [
      "process-early-success",
      ["-e", "process.stdout.write('[]');process.exit(0)"],
      { requireEof: true, input: Buffer.alloc(1024 * 1024, 0x61) },
      ["early_output", "input_error", "incomplete_input"],
    ],
  ]) {
    const start = performance.now();
    const output = await execute(process.execPath, args, {
      cwd: suite,
      env: environment(suite),
      timeoutMs: 1000,
      ...options,
    });
    const actual = output.failure ?? output.status;
    rows.push({
      id,
      code: output.status,
      reason: output.failure,
      expected,
      passed: expected.includes(actual) && safe(output.stdout) && safe(output.stderr),
      ms: Math.round(performance.now() - start),
    });
  }

  async function registryCase(id, data, expectedReason) {
    const start = performance.now();
    const file = path.join(suite, id + ".json");
    writeFileSync(file, typeof data === "string" ? data : JSON.stringify(data, null, 2) + "\n");
    let reason = "accepted";
    let records;
    try {
      records = await loadApprovedBinaries(file);
    } catch (error) {
      reason = error.reason ?? "internal_error";
    }
    rows.push({
      id,
      reason,
      code: reason === "accepted" ? 0 : 2,
      passed: reason === expectedReason && safe(JSON.stringify(records ?? reason)),
      ms: Math.round(performance.now() - start),
    });
  }
  await registryCase("registry-reviewed-read", reviewed, "accepted");
  for (const [key, replacement] of [
    ["path", "other/favicon.ico"],
    ["blob", "0".repeat(40)],
    ["sha256", "0".repeat(64)],
    ["type", "application/octet-stream"],
  ]) {
    await registryCase(
      "registry-change-" + key,
      [{ ...reviewed[0], [key]: replacement }],
      "unreviewed_binary_registry",
    );
  }
  await registryCase(
    "registry-unreviewed-addition",
    [...reviewed, { ...reviewed[0], path: "another.ico" }],
    "unreviewed_binary_registry",
  );
  await registryCase("registry-invalid-json", "{", "unreviewed_binary_registry");
  await registryCase("registry-empty", [], "unreviewed_binary_registry");
  const noRepo = await scanIndex({ betterleaks });
  rows.push({
    id: "explicit-api-target-required",
    code: noRepo.code,
    passed:
      noRepo.code === 2 && noRepo.phase === "repository" && noRepo.reason === "invalid_options",
  });
  const badTarget = await runCli(["--repo", suite]);
  rows.push({
    id: "CLI-arbitrary-target-rejected",
    code: badTarget.code,
    passed:
      badTarget.code === 2 &&
      badTarget.phase === "configuration" &&
      badTarget.reason === "invalid_cli_options",
  });

  const env = environment(suite);
  rows.push({
    id: "platform-empty-config-and-isolation",
    code: 0,
    passed:
      env.GIT_CONFIG_GLOBAL === path.join(suite, "git-global.conf") &&
      env.GIT_CONFIG_SYSTEM === path.join(suite, "git-system.conf") &&
      env.GIT_NO_LAZY_FETCH === "1" &&
      !("Path" in env),
  });
  const combined =
    readFileSync(sourceFile, "utf8") + readFileSync(fileURLToPath(import.meta.url), "utf8");
  rows.push({
    id: "no-machine-specific-paths",
    code: 0,
    passed: !/(?:[A-Za-z]:[\\/]|\/home\/|\/Users\/)/.test(combined),
  });

  // El archivo es un artefacto ficticio; su hash NO representa una huella oficial.
  const fakeFile = path.join(suite, "scanner-fixture.bin");
  writeFileSync(fakeFile, "synthetic scanner fixture\n");
  const fakeHash = createHash("sha256").update(readFileSync(fakeFile)).digest("hex");
  const validFinding = [
    {
      RuleID: "synthetic-test-rule",
      Description: "Synthetic finding",
      Match: "REDACTED",
      Secret: "REDACTED",
      Fingerprint: "synthetic:1",
      File: "",
      StartLine: 1,
      EndLine: 1,
      StartColumn: 1,
      EndColumn: 1,
    },
  ];
  const canaries = [];
  async function simulated(file, args, options) {
    if (file === fakeFile) {
      syntheticEngineResponses++;
      if (args[0] === "version") {
        return response(0, "1.10.1\n");
      }
      if (args[0] === "stdin") {
        if (options.phase === "selftest_positive") {
          canaries.push(options.input.toString());
          return response(10, JSON.stringify([{ ...validFinding[0], RuleID: SELFTEST.rule }]));
        }
        return response(0, "[]");
      }
    }
    return traced(file, args, options);
  }
  const fakeOptions = { betterleaks: fakeFile, betterleaksSha256: fakeHash };
  const sample = repo("new-controls");
  const invalidLayout = path.join(suite, "absent-git-layout");
  mkdirSync(invalidLayout);
  await check(
    "repository-absent-git-layout",
    invalidLayout,
    2,
    "repository",
    "invalid_repository_layout",
    fakeOptions,
    simulated,
  );
  await check(
    "canary-and-clean-controls",
    sample,
    0,
    "index_recheck",
    "clean",
    fakeOptions,
    simulated,
  );
  await check(
    "canary-is-identical-per-operation",
    sample,
    0,
    "index_recheck",
    "clean",
    fakeOptions,
    simulated,
  );
  rows.push({
    id: "fixed-canary-shape-and-nondisclosure",
    code: 0,
    passed:
      canaries.length >= 2 &&
      new Set(canaries).size === 1 &&
      canaries.every(
        (value) =>
          value === scannerCanary().toString() &&
          /^AGE-SECRET-KEY-1[QPZRY9X8GF2TVDW0S3JN54KHCE6MUA7L]{58}\n$/.test(value),
      ) &&
      SELFTEST.version === "1.10.1" &&
      canaries.every((canary) => {
        const token = canary.trim();
        return (
          token &&
          [token, token.slice(0, 16), token.slice(-16)].every(
            (part) => !JSON.stringify(rows).includes(part),
          )
        );
      }),
  });
  for (const [id, input, expected] of [
    ["integrity-missing", "", "missing_scanner_sha256"],
    ["integrity-invalid", "not-a-sha256", "invalid_scanner_sha256"],
    ["integrity-mismatch", "0".repeat(64), "scanner_sha256_mismatch"],
  ]) {
    await check(
      id,
      sample,
      2,
      "integrity",
      expected,
      { ...fakeOptions, betterleaksSha256: input },
      simulated,
    );
  }
  await check(
    "integrity-file-missing",
    sample,
    2,
    "integrity",
    "unavailable",
    { ...fakeOptions, betterleaks: path.join(suite, "absent-scanner.exe") },
    simulated,
  );
  await check(
    "integrity-directory-rejected",
    sample,
    2,
    "integrity",
    "invalid_scanner_file",
    { ...fakeOptions, betterleaks: suite },
    simulated,
  );
  const oversized = path.join(suite, "oversized-scanner.bin");
  writeFileSync(oversized, "");
  truncateSync(oversized, 256 * 1024 * 1024 + 1);
  await check(
    "integrity-size-before-read",
    sample,
    2,
    "integrity",
    "scanner_size_limit",
    { ...fakeOptions, betterleaks: oversized },
    simulated,
  );
  for (const [id, phase, output, reason] of [
    ["engine-always-empty", "selftest_positive", response(0), "canary_not_detected"],
    [
      "engine-clean-control-false-positive",
      "selftest_clean",
      response(10, JSON.stringify(validFinding)),
      "clean_control_detected",
    ],
    [
      "engine-unredacted-canary",
      "selftest_positive",
      response(10, JSON.stringify([{ ...validFinding[0], Secret: "not-redacted" }])),
      "invalid_scanner_report",
    ],
    [
      "engine-malformed-canary-report",
      "selftest_positive",
      response(10, "[{}]"),
      "invalid_scanner_report",
    ],
    ["engine-canary-execution-error", "selftest_positive", response(7), "scanner_error"],
    [
      "engine-wrong-canary-rule",
      "selftest_positive",
      response(10, JSON.stringify(validFinding)),
      "canary_rule_not_detected",
    ],
  ]) {
    await check(id, sample, 2, phase, reason, fakeOptions, (file, args, options) =>
      file === fakeFile && options.phase === phase
        ? Promise.resolve(output)
        : simulated(file, args, options),
    );
  }

  function junction(source, target) {
    symlinkSync(source, target, process.platform === "win32" ? "junction" : "dir");
    createdLinks.push(target);
  }
  function moveWithinSuite(source, target) {
    for (const candidate of [source, target]) {
      const relative = path.relative(suite, path.resolve(candidate));
      if (!relative || relative.split(path.sep)[0] === ".." || path.isAbsolute(relative)) {
        throw new Error("unsafe fixture move");
      }
    }
    renameSync(source, target);
  }
  for (const kind of ["objects", "pack", "info", "loose", "internal-chain"]) {
    const target = repo("store-" + kind);
    const objects = path.join(target, ".git", "objects");
    const external = path.join(suite, "outside-" + kind);
    let linkPath;
    let reason;
    try {
      if (kind === "objects") {
        linkPath = objects;
        moveWithinSuite(objects, external);
        junction(external, linkPath);
      } else if (kind === "loose") {
        const oid = blob(target, fixture);
        linkPath = path.join(objects, oid.slice(0, 2));
        moveWithinSuite(linkPath, external);
        junction(external, linkPath);
      } else if (kind === "internal-chain") {
        mkdirSync(external);
        const bridge = path.join(objects, "bridge");
        junction(external, bridge);
        junction(bridge, path.join(objects, "apparently-inside"));
      } else {
        linkPath = path.join(objects, kind);
        moveWithinSuite(linkPath, external);
        junction(external, linkPath);
      }
    } catch (error) {
      reason = ["EPERM", "EACCES", "ENOSYS", "ENOTSUP"].includes(error.code)
        ? "link_creation_not_permitted"
        : null;
      if (!reason) {
        throw error;
      }
    }
    if (reason) {
      rows.push({ id: "store-link-" + kind, status: "not_verified", reason });
    } else {
      await check(
        "store-link-" + kind,
        target,
        2,
        "repository",
        "object_store_link",
        fakeOptions,
        simulated,
      );
    }
  }
  const alternates = repo("store-alternates-new");
  writeFileSync(path.join(alternates, ".git", "objects", "info", "alternates"), suite);
  await check(
    "store-alternates-new",
    alternates,
    2,
    "repository",
    "unsupported_object_store",
    fakeOptions,
    simulated,
  );
  const remoteConfig = repo("store-promisor");
  appendFileSync(
    path.join(remoteConfig, ".git", "config"),
    '\n[remote "fixture"]\n\tpromisor = true\n',
  );
  await check(
    "store-promisor-config",
    remoteConfig,
    2,
    "repository",
    "unsupported_repository_configuration",
    fakeOptions,
    simulated,
  );
  const includeConfig = repo("store-include");
  appendFileSync(
    path.join(includeConfig, ".git", "config"),
    "\n[include]\n\tpath = omitted-private.conf\n",
  );
  await check(
    "store-include-without-following",
    includeConfig,
    2,
    "repository",
    "unsupported_repository_configuration",
    fakeOptions,
    simulated,
  );
  await check(
    "store-entry-limit",
    sample,
    2,
    "repository",
    "object_store_limit",
    { ...fakeOptions, inspectionLimits: { entries: 1 } },
    simulated,
  );
  await check(
    "store-depth-limit",
    sample,
    2,
    "repository",
    "object_store_limit",
    { ...fakeOptions, inspectionLimits: { depth: 1 } },
    simulated,
  );
  let changed = false;
  await check(
    "store-structural-recheck",
    sample,
    2,
    "object_store_recheck",
    "object_store_changed",
    fakeOptions,
    async (file, args, options) => {
      const output = await simulated(file, args, options);
      if (!changed && options.phase === "scanner" && file === fakeFile) {
        writeFileSync(path.join(sample, ".git", "objects", "unexpected-entry"), "fixture");
        changed = true;
      }
      return output;
    },
  );

  await check(
    "store-time-limit",
    sample,
    2,
    "repository",
    "object_store_limit",
    { ...fakeOptions, inspectionLimits: { ms: 1 } },
    simulated,
  );
  await check(
    "integrity-unusable-executable",
    sample,
    2,
    "version",
    process.platform === "win32" ? "wrong_scanner_version" : "unavailable",
    fakeOptions,
    execute,
  );

  const late = repo("store-late-link");
  let lateLink = false;
  await check(
    "store-link-introduced-during-analysis",
    late,
    2,
    "object_store_recheck",
    "object_store_link",
    fakeOptions,
    async (file, args, options) => {
      const output = await simulated(file, args, options);
      if (!lateLink && options.phase === "scanner" && file === fakeFile) {
        const pack = path.join(late, ".git", "objects", "pack");
        const outside = path.join(suite, "late-outside-pack");
        moveWithinSuite(pack, outside);
        junction(outside, pack);
        lateLink = true;
      }
      return output;
    },
  );

  const noCoverage = repo("engine-per-entry-limit", fixture);
  const incompleteEngine = await scanIndex({ repo: noCoverage, ...fakeOptions }, simulated);
  limitations.push({
    id: "canary_not_per_entry_attestation",
    observedCodeWithSimulatedOmission: incompleteEngine.code,
    description:
      "Un motor simulado puede pasar el canario y omitir otra entrada. No se certifica cobertura absoluta.",
  });

  const cleanupProbe = mkdtempSync(path.join(os.tmpdir(), "zuma-security-tests-cleanup-"));
  const sentinelDirectory = path.join(suite, "cleanup-sentinel");
  mkdirSync(sentinelDirectory);
  const sentinel = path.join(sentinelDirectory, "keep.txt");
  writeFileSync(sentinel, "fixture");
  let cleanupLinkCreated = false;
  try {
    junction(sentinelDirectory, path.join(cleanupProbe, "link"));
    createdLinks.pop();
    cleanupLinkCreated = true;
    throw new Error("planned test failure");
  } catch (error) {
    if (error.message !== "planned test failure") {
      rows.push({
        id: "cleanup-after-failure-with-link",
        status: "not_verified",
        reason: "link_unavailable",
      });
    }
  } finally {
    await removeTemporaryTree(cleanupProbe, "zuma-security-tests-");
  }
  if (cleanupLinkCreated) {
    rows.push({
      id: "cleanup-after-failure-with-link",
      code: 0,
      passed: !existsSync(cleanupProbe) && existsSync(sentinel),
    });
  }
  rows.push({
    id: "non-symbolic-windows-reparse-tag-fixture",
    status: "not_verified",
    reason: "only_junction_reparse_tags_created",
  });
  rows.push({
    id: "special-files-fixture",
    status: "not_verified",
    reason: "no_portable_native_node_fifo_creation_on_this_platform",
  });

  const ioPayload = randomBytes(1024 * 1024);
  const ioOutput = await execute(
    process.execPath,
    [
      "-e",
      "const h=require('node:crypto').createHash('sha256');process.stdin.on('data',b=>h.update(b));process.stdin.on('end',()=>process.stdout.write(h.digest('hex')));",
    ],
    { cwd: suite, env: environment(suite), input: ioPayload, requireEof: true, timeoutMs: 5000 },
  );
  rows.push({
    id: "native-launcher-preserves-stdin-bytes",
    code: ioOutput.status,
    passed:
      ioOutput.status === 0 &&
      !ioOutput.failure &&
      ioOutput.inputComplete &&
      ioOutput.stdout.toString() === createHash("sha256").update(ioPayload).digest("hex"),
  });
  const argumentValues = ["space value", "snow-\u96ea", 'quote"slash\\'];
  const argumentOutput = await execute(
    process.execPath,
    ["-e", "process.stdout.write(JSON.stringify(process.argv.slice(1)))", ...argumentValues],
    { cwd: suite, env: environment(suite), timeoutMs: 5000 },
  );
  rows.push({
    id: "native-launcher-preserves-arguments",
    code: argumentOutput.status,
    passed:
      argumentOutput.status === 0 &&
      !argumentOutput.failure &&
      argumentOutput.stdout.toString() === JSON.stringify(argumentValues),
  });

  function alive(pid) {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      if (error.code === "ESRCH") {
        return false;
      }
      throw error;
    }
  }
  async function waitDead(pids, ms = 4000) {
    const deadline = performance.now() + ms;
    while (pids.some(alive) && performance.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return pids.every((pid) => !alive(pid));
  }
  for (const mode of ["timeout", "abort", "parent-exits"]) {
    const start = performance.now();
    const pidFile = path.join(suite, "process-" + mode + ".json");
    const childProgram = "setInterval(()=>{},1000)";
    const program =
      "const c=require('node:child_process').spawn(process.execPath," +
      JSON.stringify(["-e", childProgram]) +
      ",{stdio:'ignore',windowsHide:true});" +
      "require('node:fs').writeFileSync(" +
      JSON.stringify(pidFile) +
      ",JSON.stringify({parent:process.pid,child:c.pid}));" +
      (mode === "parent-exits" ? "process.exit(0)" : "setInterval(()=>{},1000)");
    const aborter = new AbortController();
    const running = execute(process.execPath, ["-e", program], {
      cwd: suite,
      env: environment(suite),
      timeoutMs: mode === "timeout" ? 1500 : 5000,
      signal: aborter.signal,
    });
    const readyDeadline = performance.now() + 4000;
    while (!existsSync(pidFile) && performance.now() < readyDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    let pids = [];
    if (existsSync(pidFile)) {
      const ids = JSON.parse(readFileSync(pidFile, "utf8"));
      pids = [ids.parent, ids.child];
      pids.forEach((pid) => ownedPids.add(pid));
    }
    if (mode === "abort") {
      aborter.abort();
    }
    const output = await running;
    const gone = pids.length === 2 && (await waitDead(pids));
    rows.push({
      id: "process-tree-" + mode,
      code: output.status,
      reason: output.failure,
      passed:
        gone &&
        (mode === "parent-exits"
          ? output.status === 0
          : output.failure === (mode === "timeout" ? "timeout" : "interrupted")),
      ms: Math.round(performance.now() - start),
    });
  }
  rows.push({
    id: "platform-process-implementation",
    status: "not_executed",
    reason:
      process.platform === "win32"
        ? "posix_process_groups_need_linux_or_macos"
        : "windows_job_objects_need_windows",
  });
  requirementsPending.push({
    id: "other_platform_execution",
    reason: "No se ha verificado la rama del otro sistema operativo.",
  });
  requirementsPending.push({
    id: "other_reparse_tags",
    reason:
      process.platform === "win32"
        ? "Se probaron junctions; no se creó un fixture de cada etiqueta de reanálisis de Windows."
        : "Requiere Windows.",
  });
} catch {
  rows.push({
    id: "test-harness-execution",
    status: "failed",
    reason: "controlled_harness_failure",
  });
} finally {
  for (const pid of ownedPids) {
    try {
      process.kill(pid, 0);
      process.kill(pid, "SIGKILL");
    } catch (error) {
      if (error.code !== "ESRCH") {
        rows.push({ id: "owned-process-cleanup", status: "failed", reason: "cleanup_error" });
      }
    }
  }
  const noOwnedProcesses = () =>
    [...ownedPids].every((pid) => {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        return error.code === "ESRCH";
      }
    });
  const cleanupDeadline = performance.now() + 3000;
  while (!noOwnedProcesses() && performance.now() < cleanupDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  processCleanupVerified = noOwnedProcesses();
  if (!processCleanupVerified) {
    rows.push({ id: "owned-processes-still-active", status: "failed", reason: "cleanup_error" });
  }
  try {
    await disposeRuntime();
    runtimeCleanupVerified = true;
  } catch {
    rows.push({ id: "runtime-cleanup", status: "failed", reason: "cleanup_error" });
  }
  try {
    for (const link of createdLinks.reverse()) {
      if (lstatSync(link, { throwIfNoEntry: false })?.isSymbolicLink()) {
        if (process.platform === "win32") {
          rmdirSync(link);
        } else {
          unlinkSync(link);
        }
      }
    }
    await removeTemporaryTree(suite, "zuma-security-tests-");
    cleanupVerified = !existsSync(suite);
  } catch {
    rows.push({ id: "temporary-cleanup", status: "failed", reason: "cleanup_error" });
  }
}
const normalized = rows.map((row) => ({
  ...row,
  status: row.status ?? (row.passed ? "passed" : "failed"),
}));
const totals = Object.fromEntries(
  ["passed", "failed", "not_executed", "not_verified"].map((status) => [
    status,
    normalized.filter((row) => row.status === status).length,
  ]),
);
const testsPassed =
  totals.failed === 0 &&
  rawRedactionPassed &&
  boundaryPassed &&
  cleanupVerified &&
  processCleanupVerified &&
  runtimeCleanupVerified;
process.stdout.write(
  JSON.stringify(
    {
      scanner: "Betterleaks 1.10.1",
      totalMs: Math.round(performance.now() - began),
      testsPassed,
      allRequirementsVerified:
        testsPassed &&
        totals.not_verified === 0 &&
        totals.not_executed === 0 &&
        requirementsPending.length === 0,
      totals,
      rawReports,
      realEngineResponses,
      realSelftests,
      syntheticEngineResponses,
      rawRedactionPassed,
      boundaryPassed,
      cleanupVerified,
      processCleanupVerified,
      runtimeCleanupVerified,
      integritySource: realReady ? "configured_expected_sha256" : "synthetic_fixture_only",
      knownLimitations: limitations,
      requirementsPending,
      rows: normalized,
    },
    null,
    2,
  ) + "\n",
);
process.exitCode = testsPassed ? 0 : 2;
