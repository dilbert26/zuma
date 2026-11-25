import { z } from "zod";

export const ADMIN_SESSION_SECONDS = 8 * 60 * 60;
export const ADMIN_FRESH_SECONDS = 5 * 60;
export const authenticationIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9_-]+$/);

/** La contraseña conserva sus caracteres; no aplicar trim ni normalización. */
export const administratorLoginSchema = z.strictObject({
  email: z.string().trim().toLowerCase().pipe(z.email().max(254)),
  password: z.string().min(15).max(128),
});

export const developmentAuthenticationSchema = z.strictObject({
  origin: z
    .string()
    .max(256)
    .refine((value) => {
      try {
        const url = new URL(value);
        return (
          ["http:", "https:"].includes(url.protocol) &&
          ["localhost", "127.0.0.1"].includes(url.hostname) &&
          !url.username &&
          !url.password &&
          !url.search &&
          !url.hash &&
          url.pathname === "/" &&
          value.replace(/\/$/, "") === url.origin
        );
      } catch {
        return false;
      }
    }),
  signingKey: z
    .string()
    .min(32)
    .max(256)
    .refine((value) => !/[\s\x00-\x1f\x7f]/.test(value) && new Set(value).size >= 16),
});

export const authenticationSessionSchema = z.object({
  session: z.object({
    id: authenticationIdSchema,
    userId: authenticationIdSchema,
    createdAt: z.date(),
    expiresAt: z.date(),
  }),
  user: z.object({ id: authenticationIdSchema }),
});

export const administratorBindingSchema = z.strictObject({
  userId: authenticationIdSchema,
  enabled: z.boolean(),
});

export const adminAuditSchema = z.strictObject({
  entity: z.enum(["brand", "category", "product", "variant"]),
  entityId: z.uuid(),
  operation: z.enum(["create", "update", "activate", "deactivate", "publish"]),
  changedFields: z
    .array(
      z.enum([
        "name",
        "slug",
        "isActive",
        "brandId",
        "categoryId",
        "description",
        "status",
        "isFeatured",
        "primaryImage",
        "sku",
        "label",
        "acquisitionCostCents",
        "regularPriceCents",
        "availabilityMode",
      ]),
    )
    .min(1)
    .max(15)
    .refine((fields) => new Set(fields).size === fields.length),
});
