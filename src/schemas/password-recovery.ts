import { z } from "zod";
import { administratorLoginSchema } from "./auth.ts";
export const recoveryRequestSchema = z.strictObject({
  email: administratorLoginSchema.shape.email,
});
export const recoveryResetSchema = z.strictObject({
  token: z
    .string()
    .min(20)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/),
  newPassword: administratorLoginSchema.shape.password,
});
/** El fragmento no viaja en HTTP; no se conserva el token en almacenamiento persistente. */
export function recoveryToken(fragment: string) {
  const data = new URLSearchParams(fragment.replace(/^#/, ""));
  if ([...data.keys()].some((k) => k !== "token") || data.getAll("token").length !== 1) {
    return null;
  }
  const value = recoveryResetSchema.shape.token.safeParse(data.get("token"));
  return value.success ? value.data : null;
}
