import "server-only";
import { z } from "zod";
import {
  DEVELOPMENT_PROJECT_REF,
  DevelopmentConfigurationError,
  developmentPoolConfig,
} from "./development-database.ts";
import { developmentAuthenticationSchema } from "../schemas/auth.ts";

const runtimeEnvironment = z.object({
  NODE_ENV: z.literal("development"),
  ZUMA_DEV_PROJECT_REF: z.literal(DEVELOPMENT_PROJECT_REF),
  ZUMA_DEV_RUNTIME_URL: z.string().min(1).max(4096),
  ZUMA_DEV_AUTH_ORIGIN: z.string(),
  ZUMA_DEV_AUTH_SECRET: z.string(),
  VERCEL: z.undefined().optional(),
});

/**
 * Carga explícita de variables de servidor y CA suministrada por un lector seguro.
 * Sin process.env implícito, dotenv, DATABASE_URL, archivos administrativos ni conexiones.
 * No pasar el resultado a componentes cliente, respuestas HTTP ni registros.
 */
export function loadDevelopmentRuntimeConfiguration(
  environment: Readonly<Record<string, string | undefined>>,
  ca: string,
) {
  try {
    const input = runtimeEnvironment.parse(environment);
    const database = {
      environment: "development" as const,
      projectRef: input.ZUMA_DEV_PROJECT_REF,
      connectionUrl: input.ZUMA_DEV_RUNTIME_URL,
      ca,
    };
    const poolConfig = developmentPoolConfig(database);
    const authentication = developmentAuthenticationSchema.parse({
      origin: input.ZUMA_DEV_AUTH_ORIGIN,
      signingKey: input.ZUMA_DEV_AUTH_SECRET,
    });
    return { database, poolConfig, authentication };
  } catch {
    throw new DevelopmentConfigurationError();
  }
}
