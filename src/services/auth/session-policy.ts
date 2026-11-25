import "server-only";
import { z } from "zod";
import { ADMIN_SESSION_SECONDS } from "../../schemas/auth.ts";

const dates = z.object({ createdAt: z.date(), expiresAt: z.date() });

/** Better Auth 1.7.28 propone 24 h para rememberMe=false: limitar antes de persistir. */
export function administrativeSessionExpiry(input: unknown): Date {
  const parsed = dates.safeParse(input);
  if (!parsed.success || parsed.data.expiresAt <= parsed.data.createdAt) {
    throw new Error("La duración de la sesión administrativa no es válida");
  }
  return new Date(
    Math.min(
      parsed.data.expiresAt.getTime(),
      parsed.data.createdAt.getTime() + ADMIN_SESSION_SECONDS * 1000,
    ),
  );
}
