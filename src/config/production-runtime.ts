import "server-only";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import type { PoolConfig } from "pg";
import { DEVELOPMENT_PROJECT_REF, DevelopmentConfigurationError } from "./development-database.ts";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "./development-schema.ts";
import { developmentAuthenticationSchema } from "../schemas/auth.ts";

const originalProjectHash = "d2117ed701104924fa1d45a297c6e9e0494919c1a121cdddc345d9f132b9f0f2";
export function productionAdministrationEnabled(environment = process.env) {
  return (
    environment.NODE_ENV === "production" &&
    environment.ZUMA_ENVIRONMENT === "production" &&
    environment.ZUMA_ADMIN_ENABLED === "true"
  );
}
/** Solo configuración explícita; nunca DATABASE_URL, variables DEV ni archivos locales. */
export function loadProductionRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
) {
  try {
    if (!productionAdministrationEnabled(environment as NodeJS.ProcessEnv)) {
      throw new Error();
    }
    if (
      environment.NODE_TLS_REJECT_UNAUTHORIZED !== undefined &&
      environment.NODE_TLS_REJECT_UNAUTHORIZED !== "1"
    ) {
      throw new Error();
    }
    const reference = z
      .string()
      .regex(/^[a-z]{20}$/)
      .parse(environment.ZUMA_PRODUCTION_PROJECT_REF);
    if (
      reference === DEVELOPMENT_PROJECT_REF ||
      createHash("sha256").update(reference).digest("hex") === originalProjectHash
    ) {
      throw new Error();
    }
    const origin = z.url().parse(environment.ZUMA_PRODUCTION_ORIGIN),
      url = new URL(origin);
    if (
      url.protocol !== "https:" ||
      url.origin !== origin ||
      url.username ||
      url.password ||
      url.hostname === "localhost" ||
      url.hostname.endsWith(".localhost") ||
      isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0 ||
      url.hostname.endsWith(".local") ||
      !url.hostname.includes(".")
    ) {
      throw new Error();
    }
    const signingKey = developmentAuthenticationSchema.shape.signingKey.parse(
      environment.ZUMA_PRODUCTION_AUTH_SECRET,
    );
    const connection = new URL(
      z.string().min(1).max(4096).parse(environment.ZUMA_PRODUCTION_RUNTIME_URL),
    );
    const user = decodeURIComponent(connection.username),
      password = decodeURIComponent(connection.password);
    const direct = connection.hostname === `db.${reference}.supabase.co` && user === "zuma_app";
    const session =
      /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(connection.hostname) &&
      user === `zuma_app.${reference}`;
    const ca = z.string().min(1).max(65536).parse(environment.ZUMA_PRODUCTION_DATABASE_CA);
    if (
      !["postgres:", "postgresql:"].includes(connection.protocol) ||
      connection.port !== "5432" ||
      connection.pathname !== "/postgres" ||
      connection.search ||
      connection.hash ||
      (!direct && !session) ||
      !password ||
      /[\x00-\x1f\x7f]/.test(password) ||
      !/^-----BEGIN CERTIFICATE-----\r?\n/.test(ca) ||
      !ca.trimEnd().endsWith("-----END CERTIFICATE-----") ||
      ca.includes("PRIVATE KEY")
    ) {
      throw new Error();
    }
    const poolConfig: PoolConfig = {
      host: connection.hostname,
      port: 5432,
      database: "postgres",
      user,
      password,
      ssl: { ca, rejectUnauthorized: true },
      options:
        "-c search_path=zuma -c statement_timeout=15000 -c lock_timeout=3000 -c idle_in_transaction_session_timeout=30000",
      max: 1,
      idleTimeoutMillis: 10000,
      connectionTimeoutMillis: 10000,
      query_timeout: 20000,
    };
    const marker = JSON.stringify({
      ...JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER),
      purpose: "zuma-production",
      projectRef: reference,
    });
    return { poolConfig, authentication: { origin, signingKey }, reference, marker };
  } catch {
    throw new DevelopmentConfigurationError();
  }
}
