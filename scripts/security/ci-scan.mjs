import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdtemp, open, realpath, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  disposeRuntime,
  environment,
  execute,
  loadApprovedBinaries,
  scanIndex,
} from "./scan-secrets.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CAP = 2 * 1024 * 1024;
const TRUSTED_FILES = [
  "scripts/security/ci-scan.mjs",
  "scripts/security/scan-secrets.mjs",
  "security/approved-binaries.json",
];
const decoder = new TextDecoder("utf-8", { fatal: true });
class CiBlock extends Error {
  constructor(reason) {
    super();
    this.reason = reason;
  }
}
const block = (reason) => {
  throw new CiBlock(reason);
};
const overlaps = (a, b) => {
  const relative = path.relative(a, b);
  return relative === "" || (!relative.startsWith(".." + path.sep) && !path.isAbsolute(relative));
};
const metadataEqual = (a, b) =>
  ["dev", "ino", "size", "mtimeNs", "ctimeNs", "mode", "nlink"].every((key) => a[key] === b[key]);

function records(data, index) {
  const lines = decoder.decode(data).split("\0");
  if (lines.pop() !== "" || lines.length > 1000) {
    block("invalid_checkout_entries");
  }
  const parsed = new Map();
  for (const line of lines) {
    const match = (
      index
        ? /^(100644|100755) ([a-f0-9]{40}|[a-f0-9]{64}) 0\t([\s\S]+)$/
        : /^(100644|100755) blob ([a-f0-9]{40}|[a-f0-9]{64})\t([\s\S]+)$/
    ).exec(line);
    if (!match || parsed.has(match[3])) {
      block("invalid_checkout_entries");
    }
    parsed.set(match[3], { mode: match[1], oid: match[2] });
  }
  return parsed;
}

// Verifica bytes ejecutables confiables; nunca lee archivos de trabajo del objetivo.
async function trustedFile(root, name, expected) {
  let current = root;
  for (const part of name.split("/")) {
    current = path.join(current, part);
    const info = await lstat(current, { bigint: true });
    if (info.isSymbolicLink() || path.relative(current, await realpath(current)) !== "") {
      block("unsafe_trusted_file");
    }
  }
  const before = await lstat(current, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(CAP)) {
    block("unsafe_trusted_file");
  }
  const handle = await open(current, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!metadataEqual(before, opened)) {
      block("trusted_checkout_changed");
    }
    const hash = createHash(expected.length === 40 ? "sha1" : "sha256");
    hash.update(Buffer.from("blob " + opened.size + "\0"));
    const buffer = Buffer.alloc(64 * 1024);
    let offset = 0;
    while (offset < Number(opened.size)) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, Number(opened.size) - offset),
        offset,
      );
      if (!bytesRead) {
        block("trusted_checkout_changed");
      }
      hash.update(buffer.subarray(0, bytesRead));
      offset += bytesRead;
    }
    if (
      !metadataEqual(opened, await handle.stat({ bigint: true })) ||
      !metadataEqual(opened, await lstat(current, { bigint: true })) ||
      path.relative(current, await realpath(current)) !== "" ||
      hash.digest("hex") !== expected
    ) {
      block("trusted_checkout_changed");
    }
  } finally {
    await handle.close();
  }
}

async function checkout(root, sha, directory, signal, trusted) {
  const git = async (args, optional = false, input) => {
    const result = await execute(
      "git",
      ["--no-optional-locks", "-c", "core.fsmonitor=false", "-C", root, ...args],
      { cwd: directory, env: environment(directory), signal, input, cap: CAP, timeoutMs: 10000 },
    );
    if (
      result.failure ||
      result.stderr.length ||
      (result.status !== 0 && !(optional && result.status === 1))
    ) {
      block("checkout_git_error");
    }
    return result;
  };
  const gitDirectory = path.join(root, ".git");
  const info = await lstat(gitDirectory);
  if (
    !info.isDirectory() ||
    info.isSymbolicLink() ||
    path.relative(gitDirectory, await realpath(gitDirectory)) !== ""
  ) {
    block("unsupported_checkout");
  }
  const configPath = path.join(gitDirectory, "config");
  const configInfo = await lstat(configPath, { bigint: true });
  if (
    !configInfo.isFile() ||
    configInfo.isSymbolicLink() ||
    configInfo.nlink !== 1n ||
    path.relative(configPath, await realpath(configPath)) !== ""
  ) {
    block("unsupported_checkout");
  }
  const forbidden = await git(
    [
      "config",
      "--file",
      configPath,
      "--no-includes",
      "--name-only",
      "--get-regexp",
      "^(include\\.|includeif\\.|extensions\\.partialclone$|remote\\..*\\.promisor$|core\\.alternaterefscommand$)",
    ],
    true,
  );
  if (forbidden.status !== 1) {
    block("unsupported_checkout");
  }
  const sparse = await git(["config", "--local", "--bool", "--get", "core.sparseCheckout"], true);
  if (sparse.status === 0 && decoder.decode(sparse.stdout).trim() !== "false") {
    block("incomplete_checkout");
  }
  for (const [args, expected] of [
    [["rev-parse", "HEAD"], sha],
    [["rev-parse", "--show-toplevel"], root],
    [["rev-parse", "--absolute-git-dir"], gitDirectory],
  ]) {
    const observed = decoder.decode((await git(args)).stdout).trim();
    if (args[1] === "HEAD" ? observed !== expected : path.relative(expected, observed) !== "") {
      block("checkout_identity_mismatch");
    }
  }
  const tree = records((await git(["ls-tree", "-r", "-z", "--full-tree", sha])).stdout, false);
  const indexed = records((await git(["ls-files", "--stage", "--full-name", "-z"])).stdout, true);
  if (
    tree.size !== indexed.size ||
    [...tree].some(([name, entry]) => {
      const other = indexed.get(name);
      return !other || entry.mode !== other.mode || entry.oid !== other.oid;
    })
  ) {
    block("index_tree_mismatch");
  }
  // Un índice puede enumerar un blob ausente: comprobar disponibilidad sin leer su contenido.
  const ids = [...new Set([...tree.values()].map((entry) => entry.oid))];
  if (ids.length) {
    const metadata = decoder
      .decode(
        (
          await git(
            ["cat-file", "--batch-check=%(objectname) %(objecttype) %(objectsize)"],
            false,
            Buffer.from(ids.join("\n") + "\n"),
          )
        ).stdout,
      )
      .split("\n");
    if (
      metadata.pop() !== "" ||
      metadata.length !== ids.length ||
      metadata.some((line, index) => {
        const match = /^([a-f0-9]+) blob ([0-9]+)$/.exec(line);
        return !match || match[1] !== ids[index] || !Number.isSafeInteger(Number(match[2]));
      })
    ) {
      block("incomplete_checkout");
    }
  }
  if (trusted) {
    for (const name of TRUSTED_FILES) {
      if (!tree.has(name)) {
        block("missing_trusted_component");
      }
      await trustedFile(root, name, tree.get(name).oid);
    }
  }
  return {
    entries: tree.size,
    uniqueBlobs: ids.length,
  };
}

// Solo admite el contrato del detector; nunca reenvía campos o diagnósticos originales.
export function validateReport(json, inventory) {
  if (typeof json !== "string" || Buffer.byteLength(json) > CAP) {
    block("invalid_scanner_report");
  }
  let report;
  try {
    report = JSON.parse(json);
  } catch {
    block("invalid_scanner_report");
  }
  const counts = [
    "entries",
    "blobs",
    "bytes",
    "findings",
    "approvedBinaryFiles",
    "approvedBinaryBlobs",
    "approvedBinaryBytes",
  ];
  if (
    !report ||
    ![0, 1, 2].includes(report.code) ||
    counts.some((key) => !Number.isSafeInteger(report[key]) || report[key] < 0)
  ) {
    block("invalid_scanner_report");
  }
  if (
    report.approvedBinaryFiles > report.entries ||
    report.approvedBinaryBlobs > report.approvedBinaryFiles ||
    report.bytes + report.approvedBinaryBytes > 16 * 1024 * 1024
  ) {
    block("inconsistent_scanner_report");
  }
  if (
    report.code !== 2 &&
    (report.phase !== "index_recheck" ||
      report.entries !== inventory.entries ||
      report.blobs + report.approvedBinaryBlobs !== inventory.uniqueBlobs ||
      (report.code === 0 ? report.findings !== 0 : report.findings === 0) ||
      report.reason !==
        (report.code === 1
          ? "findings"
          : report.approvedBinaryBlobs
            ? "clean_with_approved_binaries"
            : "clean"))
  ) {
    block("inconsistent_scanner_report");
  }
  return {
    code: report.code,
    phase: report.code === 2 ? "scanner" : "complete",
    reason: report.code === 2 ? "scanner_blocked" : report.reason,
    ...Object.fromEntries(counts.map((key) => [key, report[key]])),
  };
}

// El adaptador inyectable solo existe para pruebas; la CLI siempre usa scanIndex real.
export async function runCi(options, scan = scanIndex) {
  const started = performance.now();
  const controller = new AbortController();
  const abort = () => controller.abort();
  options.signal?.addEventListener("abort", abort, { once: true });
  const timer = setTimeout(abort, 120000);
  let directory;
  let result = { code: 2, phase: "configuration", reason: "ci_error" };
  let roots;
  let verify;
  let inventory;
  try {
    if (options.signal?.aborted) {
      controller.abort();
    }
    if (process.env.GIT_INDEX_FILE !== undefined) {
      block("unexpected_git_index_file");
    }
    if (![options.trustedSha, options.targetSha].every((sha) => /^[a-f0-9]{40}$/.test(sha ?? ""))) {
      block("invalid_commit_reference");
    }
    roots = await Promise.all(
      [options.trustedRepo, options.targetRepo].map(async (root) => {
        if (typeof root !== "string" || !path.isAbsolute(root)) {
          block("invalid_checkout_path");
        }
        if (
          (await lstat(root)).isSymbolicLink() ||
          path.relative(root, await realpath(root)) !== ""
        ) {
          block("unsafe_checkout_path");
        }
        return root;
      }),
    );
    if (overlaps(...roots) || overlaps(...roots.toReversed())) {
      block("overlapping_checkouts");
    }
    directory = await mkdtemp(path.join(tmpdir(), "zuma-ci-scan-"));
    for (const name of ["git-global.conf", "git-system.conf"]) {
      await writeFile(path.join(directory, name), "", { mode: 0o600 });
    }
    verify = async () => {
      await checkout(roots[0], options.trustedSha, directory, controller.signal, true);
      return checkout(roots[1], options.targetSha, directory, controller.signal, false);
    };
    result.phase = "checkout";
    inventory = await verify();
    // Ruta fijada al checkout confiable, nunca al registro propuesto por el PR.
    const binaryApprovals = await loadApprovedBinaries(
      path.join(roots[0], "security", "approved-binaries.json"),
    );
    result.phase = "scanner";
    const report = await scan({
      repo: roots[1],
      indexFile: path.join(roots[1], ".git", "index"),
      betterleaks: options.betterleaks,
      betterleaksSha256: options.betterleaksSha256,
      binaryApprovals,
      signal: controller.signal,
    });
    result = validateReport(JSON.stringify(report), inventory);
  } catch (error) {
    result = {
      code: 2,
      phase: result.phase,
      reason: error instanceof CiBlock ? error.reason : "ci_error",
    };
  } finally {
    // También verifica después de errores del motor; nunca convierte un fallo en éxito.
    if (verify && inventory) {
      try {
        await verify();
      } catch {
        result = { code: 2, phase: "checkout_recheck", reason: "checkout_changed_or_unverifiable" };
      }
    }
    if (controller.signal.aborted) {
      result = { code: 2, phase: "execution", reason: "interrupted_or_timeout" };
    }
    clearTimeout(timer);
    options.signal?.removeEventListener("abort", abort);
    const cleanupResults = await Promise.allSettled([
      disposeRuntime(),
      (async () => {
        if (directory) {
          for (const name of ["git-global.conf", "git-system.conf"]) {
            await unlink(path.join(directory, name));
          }
          await rmdir(directory);
        }
      })(),
    ]);
    if (cleanupResults.some((entry) => entry.status === "rejected")) {
      result = { code: 2, phase: "cleanup", reason: "cleanup_error" };
    }
  }
  return { ...result, elapsedMs: Math.round(performance.now() - started) };
}

if (typeof import.meta.main !== "boolean" || import.meta.main) {
  process.exitCode = 2;
  const controller = new AbortController();
  process.on("SIGINT", () => controller.abort());
  process.on("SIGTERM", () => controller.abort());
  const target = path.resolve(ROOT, "../target");
  const result =
    import.meta.main !== true || process.argv.length !== 2 || process.env.CI_TARGET_ROOT !== target
      ? { code: 2, phase: "configuration", reason: "invalid_ci_invocation" }
      : await runCi({
          trustedRepo: ROOT,
          trustedSha: process.env.CI_TRUSTED_SHA,
          targetRepo: target,
          targetSha: process.env.CI_TARGET_SHA,
          betterleaks: process.env.BETTERLEAKS_BIN,
          betterleaksSha256: process.env.BETTERLEAKS_SHA256,
          signal: controller.signal,
        });
  process.stdout.on("error", () => {
    process.exitCode = 2;
  });
  await new Promise((resolve) => {
    process.stdout.write(JSON.stringify(result) + "\n", (error) => {
      process.exitCode = error ? 2 : result.code;
      resolve();
    });
  });
}
