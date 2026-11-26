import "server-only";
import { z } from "zod";
import { DEVELOPMENT_PROJECT_REF } from "./development-database.ts";
import { PhotoError } from "../services/administration/photo-content.ts";

/** Solo configuración privada explícita. La comprobación de claims no verifica una firma JWT. */
export function productStorageConfiguration(input: unknown) {
  try {
    const parsed = z
      .strictObject({
        ZUMA_DEV_STORAGE_PROJECT_REF: z.literal(DEVELOPMENT_PROJECT_REF),
        ZUMA_DEV_STORAGE_ENABLED: z.literal("true"),
        ZUMA_DEV_STORAGE_SERVICE_KEY: z
          .string()
          .min(80)
          .max(8192)
          .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
      })
      .parse(input);
    const claims = JSON.parse(
      Buffer.from(parsed.ZUMA_DEV_STORAGE_SERVICE_KEY.split(".")[1], "base64url").toString("utf8"),
    );
    if (
      claims.ref !== DEVELOPMENT_PROJECT_REF ||
      claims.role !== "service_role" ||
      !Number.isSafeInteger(claims.exp) ||
      claims.exp * 1000 <= Date.now()
    ) {
      throw new Error();
    }
    // El endpoint TLS fijo verificará la clave. Nunca se envía a otro proyecto.
    return { key: parsed.ZUMA_DEV_STORAGE_SERVICE_KEY };
  } catch {
    throw new PhotoError("unavailable");
  }
}
