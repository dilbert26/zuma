import "server-only";
import { createHash } from "node:crypto";
import { isIP } from "node:net";
import { z } from "zod";
import type { PoolConfig } from "pg";
import { DEVELOPMENT_PROJECT_REF } from "./development-database.ts";
import { DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER } from "./development-schema.ts";
import { developmentAuthenticationSchema } from "../schemas/auth.ts";
import type {
  ProductionRuntimeUsernameClassification,
  ProductionRuntimeUsernameDiagnostic,
} from "../types/administration.ts";

const authorizedProductionProjectHash =
  "d2117ed701104924fa1d45a297c6e9e0494919c1a121cdddc345d9f132b9f0f2";
export const PRODUCTION_RUNTIME_CONFIGURATION_FAILURE_CODES = [
  "production_environment_invalid",
  "production_tls_policy_invalid",
  "production_project_reference_invalid",
  "production_origin_invalid",
  "production_auth_secret_invalid",
  "production_runtime_url_syntax_invalid",
  "production_database_host_invalid",
  "production_database_runtime_role_invalid",
  "production_connection_policy_invalid",
  "production_database_password_invalid",
  "production_database_ca_invalid",
  "production_schema_marker_invalid",
  "production_configuration_unknown",
] as const;
export type ProductionRuntimeConfigurationFailureCode =
  (typeof PRODUCTION_RUNTIME_CONFIGURATION_FAILURE_CODES)[number];

export class ProductionRuntimeConfigurationError extends Error {
  readonly code: ProductionRuntimeConfigurationFailureCode;
  readonly usernameDiagnostic?: ProductionRuntimeUsernameDiagnostic;

  constructor(
    code: ProductionRuntimeConfigurationFailureCode,
    usernameDiagnostic?: ProductionRuntimeUsernameDiagnostic,
  ) {
    super("La configuración de administración de producción no es válida");
    this.name = "ProductionRuntimeConfigurationError";
    this.code = code;
    this.usernameDiagnostic = usernameDiagnostic;
  }
}

function parseConfiguration<T>(
  schema: z.ZodType<T>,
  value: unknown,
  code: ProductionRuntimeConfigurationFailureCode,
): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new ProductionRuntimeConfigurationError(code);
  }
  return result.data;
}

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
      throw new ProductionRuntimeConfigurationError("production_environment_invalid");
    }
    if (
      environment.NODE_TLS_REJECT_UNAUTHORIZED !== undefined &&
      environment.NODE_TLS_REJECT_UNAUTHORIZED !== "1"
    ) {
      throw new ProductionRuntimeConfigurationError("production_tls_policy_invalid");
    }
    const reference = parseConfiguration(
      z.string().regex(/^[a-z]{20}$/),
      environment.ZUMA_PRODUCTION_PROJECT_REF,
      "production_project_reference_invalid",
    );
    if (
      reference === DEVELOPMENT_PROJECT_REF ||
      createHash("sha256").update(reference).digest("hex") !== authorizedProductionProjectHash
    ) {
      throw new ProductionRuntimeConfigurationError("production_project_reference_invalid");
    }
    const origin = parseConfiguration(
        z.url(),
        environment.ZUMA_PRODUCTION_ORIGIN,
        "production_origin_invalid",
      ),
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
      throw new ProductionRuntimeConfigurationError("production_origin_invalid");
    }
    const signingKey = parseConfiguration(
      developmentAuthenticationSchema.shape.signingKey,
      environment.ZUMA_PRODUCTION_AUTH_SECRET,
      "production_auth_secret_invalid",
    );
    const connectionValue = parseConfiguration(
      z.string().min(1).max(4096),
      environment.ZUMA_PRODUCTION_RUNTIME_URL,
      "production_runtime_url_syntax_invalid",
    );
    let connection: URL;
    try {
      connection = new URL(connectionValue);
    } catch {
      throw new ProductionRuntimeConfigurationError("production_runtime_url_syntax_invalid");
    }
    let user: string;
    let password: string;
    try {
      user = decodeURIComponent(connection.username);
      password = decodeURIComponent(connection.password);
    } catch {
      throw new ProductionRuntimeConfigurationError("production_runtime_url_syntax_invalid");
    }
    const directHost = connection.hostname === `db.${reference}.supabase.co`;
    const sessionHost = /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(connection.hostname);
    if (!directHost && !sessionHost) {
      throw new ProductionRuntimeConfigurationError("production_database_host_invalid");
    }
    const expectedRuntimeUser = directHost ? "zuma_app" : `zuma_app.${reference}`;
    const usernameClassification: ProductionRuntimeUsernameClassification =
      user === expectedRuntimeUser
        ? "expected_zuma_app"
        : sessionHost && user === `postgres.${reference}`
          ? "default_postgres"
          : "other";
    if (usernameClassification !== "expected_zuma_app") {
      throw new ProductionRuntimeConfigurationError("production_database_runtime_role_invalid", {
        classification: usernameClassification,
      });
    }
    const ca = parseConfiguration(
      z.string().min(1).max(65536),
      environment.ZUMA_PRODUCTION_DATABASE_CA,
      "production_database_ca_invalid",
    );
    if (
      !["postgres:", "postgresql:"].includes(connection.protocol) ||
      connection.port !== "5432" ||
      connection.pathname !== "/postgres" ||
      connection.search ||
      connection.hash
    ) {
      throw new ProductionRuntimeConfigurationError("production_connection_policy_invalid");
    }
    if (!password || /[\x00-\x1f\x7f]/.test(password)) {
      throw new ProductionRuntimeConfigurationError("production_database_password_invalid");
    }
    if (
      !/^-----BEGIN CERTIFICATE-----\r?\n/.test(ca) ||
      !ca.trimEnd().endsWith("-----END CERTIFICATE-----") ||
      ca.includes("PRIVATE KEY")
    ) {
      throw new ProductionRuntimeConfigurationError("production_database_ca_invalid");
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
    let marker: string;
    try {
      marker = JSON.stringify({
        ...JSON.parse(DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER),
        purpose: "zuma-production",
        projectRef: reference,
      });
    } catch {
      throw new ProductionRuntimeConfigurationError("production_schema_marker_invalid");
    }
    return {
      poolConfig,
      authentication: { origin, signingKey },
      reference,
      marker,
      usernameClassification,
    };
  } catch (error) {
    if (error instanceof ProductionRuntimeConfigurationError) {
      throw error;
    }
    throw new ProductionRuntimeConfigurationError("production_configuration_unknown");
  }
}
