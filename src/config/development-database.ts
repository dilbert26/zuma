import "server-only";
import type { PoolConfig } from "pg";
import { z } from "zod";

export const DEVELOPMENT_PROJECT_REF = "emdbwbiybqbotwdtlula";

export class DevelopmentConfigurationError extends Error {
  constructor() {
    super("La configuración de desarrollo no está autorizada");
    this.name = "DevelopmentConfigurationError";
  }
}

const databaseInput = z.strictObject({
  environment: z.literal("development"),
  projectRef: z.literal(DEVELOPMENT_PROJECT_REF),
  connectionUrl: z.string().min(1).max(4096),
  ca: z.string().min(1).max(65536),
});

/** Solo prepara opciones: no lee archivos/entorno, crea pools ni abre conexiones. */
export function developmentPoolConfig(input: unknown): PoolConfig {
  try {
    const config = databaseInput.parse(input);
    const url = new URL(config.connectionUrl);
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    const direct =
      url.hostname === `db.${DEVELOPMENT_PROJECT_REF}.supabase.co` && user === "zuma_app";
    const session =
      /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) &&
      user === `zuma_app.${DEVELOPMENT_PROJECT_REF}`;
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      url.pathname !== "/postgres" ||
      url.port !== "5432" ||
      url.search ||
      url.hash ||
      !password ||
      /[\x00-\x1f\x7f]/.test(password) ||
      (!direct && !session) ||
      !/^-----BEGIN CERTIFICATE-----\r?\n/.test(config.ca) ||
      !config.ca.trimEnd().endsWith("-----END CERTIFICATE-----") ||
      config.ca.includes("PRIVATE KEY")
    ) {
      throw new DevelopmentConfigurationError();
    }
    return {
      host: url.hostname,
      port: 5432,
      database: "postgres",
      user,
      password,
      ssl: { ca: config.ca, rejectUnauthorized: true },
      options: "-c search_path=zuma",
      max: 5,
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 10000,
    };
  } catch {
    throw new DevelopmentConfigurationError();
  }
}

/** Precondición para 3.2: comprobar sobre el mismo cliente y su canal TLS real. */
export function assertDevelopmentRuntimeIdentity(identity: unknown, tls: unknown): void {
  const session = z
    .strictObject({
      database: z.literal("postgres"),
      role: z.literal("zuma_app"),
      schema: z.literal("zuma"),
      superuser: z.literal(false),
      createDatabase: z.literal(false),
      createRole: z.literal(false),
      bypassRls: z.literal(false),
    })
    .safeParse(identity);
  const channel = z
    .object({ encrypted: z.literal(true), authorized: z.literal(true) })
    .safeParse(tls);
  if (!session.success || !channel.success) {
    throw new DevelopmentConfigurationError();
  }
}
