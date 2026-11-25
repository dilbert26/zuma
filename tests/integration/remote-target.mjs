import { createHash } from "node:crypto";

export class DevelopmentTargetError extends Error {
  constructor(reason) {
    super(`Desarrollo PostgreSQL bloqueado: ${reason}`);
    this.name = "DevelopmentTargetError";
    this.reason = reason;
  }
}

/** Solo configuración: no lee secretos, no abre conexiones ni ejecuta SQL. */
export function validateDevelopmentConnection(target, connectionString) {
  const fail = (reason) => {
    throw new DevelopmentTargetError(reason);
  };
  if (
    target?.projectName !== "zuma-development" ||
    !/^[a-z0-9]{20}$/.test(target.projectRef ?? "") ||
    !/^[a-f0-9]{64}$/.test(target.originalProjectRefSha256 ?? "") ||
    !/^[a-f0-9]{64}$/.test(target.migrationSha256 ?? "")
  ) {
    fail("target_not_pinned");
  }
  if (
    createHash("sha256").update(target.projectRef).digest("hex") === target.originalProjectRefSha256
  ) {
    fail("original_project_forbidden");
  }
  let url, user, password;
  try {
    url = new URL(connectionString);
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
  } catch {
    fail("connection_invalid");
  }
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.pathname !== "/postgres" ||
    url.port !== "5432" ||
    url.search ||
    url.hash ||
    !password ||
    /[\x00-\x1f\x7f]/.test(password)
  ) {
    fail("connection_invalid");
  }
  const direct = url.hostname === `db.${target.projectRef}.supabase.co` && user === "postgres";
  const session =
    /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) &&
    user === `postgres.${target.projectRef}`;
  if (!direct && !session) {
    fail("project_reference_mismatch");
  }
  return {
    host: url.hostname,
    port: 5432,
    database: "postgres",
    user,
    password,
    runtimeUser: session ? `zuma_app.${target.projectRef}` : "zuma_app",
  };
}

export function verifyDevelopmentSession(identity, tls) {
  if (
    identity?.database !== "postgres" ||
    identity?.role !== "postgres" ||
    identity?.readOnly !== "on" ||
    tls?.encrypted !== true ||
    tls?.authorized !== true
  ) {
    throw new DevelopmentTargetError("session_identity_unverified");
  }
}
