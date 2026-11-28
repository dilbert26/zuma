import { z } from "zod";
import { variantInputSchema } from "./catalog.ts";

export const approvalFiltersSchema = z.strictObject({
  brand: z.enum(["", "esika", "cyzone", "lbel"]).default(""),
  category: z.string().max(100).default(""),
  q: z.string().trim().max(100).default(""),
  photo: z.enum(["all", "verified", "missing", "small"]).default("verified"),
  state: z.enum(["all", "pending", "approved", "issues"]).default("all"),
  page: z.coerce.number().int().min(1).max(100).default(1),
});
export const catalogApprovalSchema = z
  .strictObject({
    operationId: z.uuid(),
    sourceId: z.uuid(),
    commercialCode: z.string().regex(/^[0-9]{5,10}$/),
    brand: z.enum(["esika", "cyzone", "lbel"]),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    variant: variantInputSchema,
    stock: z.number().int().min(0).max(1000000),
    identityConfirmed: z.literal(true),
    photoApproved: z.boolean(),
    activateTaxonomies: z.boolean(),
    publish: z.boolean(),
  })
  .superRefine((value, ctx) => {
    if (
      !value.variant.isActive ||
      (value.variant.availabilityMode === "on_request" && value.stock !== 0)
    ) {
      ctx.addIssue({
        code: "custom",
        message: "La variante debe estar activa. El encargo no registra existencias iniciales",
      });
    }
    if (
      value.publish &&
      (!value.photoApproved || (value.variant.availabilityMode === "stock" && value.stock < 1))
    ) {
      ctx.addIssue({
        code: "custom",
        message: "Publicar requiere fotografía aprobada y disponibilidad confirmada",
      });
    }
  });
export const catalogApprovalBatchSchema = z
  .strictObject({
    rows: z.array(catalogApprovalSchema).min(1).max(25),
  })
  .refine(
    ({ rows }) =>
      new Set(rows.map((r) => r.sourceId)).size === rows.length &&
      new Set(rows.map((r) => r.operationId)).size === rows.length &&
      new Set(rows.map((r) => r.variant.sku)).size === rows.length,
    "No repetir artículos, operaciones ni SKU en el lote",
  );
export type CatalogApproval = z.infer<typeof catalogApprovalSchema>;
export type ApprovalFilters = z.infer<typeof approvalFiltersSchema>;
