import "server-only";
import { z } from "zod";
import { DEVELOPMENT_PROJECT_REF } from "./development-database.ts";
import { PhotoError } from "../services/administration/photo-content.ts";

/** Clave opaca de servidor: el formato no acredita autenticidad ni proyecto. */
export function productStorageConfiguration(input: unknown) {
  try {
    const parsed = z
      .strictObject({
        ZUMA_DEV_STORAGE_PROJECT_REF: z.literal(DEVELOPMENT_PROJECT_REF),
        ZUMA_DEV_STORAGE_ENABLED: z.literal("true"),
        ZUMA_DEV_STORAGE_SECRET_KEY: z
          .string()
          // Formato oficial: 22 caracteres Base64URL, separador y 8 de checksum.
          // La longitud exacta impide aceptar un salto final mediante el ancla $.
          .length(41)
          .regex(/^sb_secret_[A-Za-z0-9_-]{22}_[A-Za-z0-9_-]{8}$/),
      })
      .parse(input);
    // Sin fallback a JWT ni variables globales. Solo Supabase autentica la clave
    // contra el endpoint TLS fijo; nunca deducir un proyecto de una clave opaca.
    return { key: parsed.ZUMA_DEV_STORAGE_SECRET_KEY };
  } catch {
    throw new PhotoError("unavailable");
  }
}
