import { z } from "zod";
import { catalogIdSchema, productInputSchema, variantInputSchema } from "./catalog.ts";

export const adminProductSaveSchema = z
  .strictObject({
    id: catalogIdSchema.optional(),
    product: productInputSchema,
    variants: z
      .array(variantInputSchema.extend({ id: catalogIdSchema.optional() }))
      .min(1)
      .max(1000),
  })
  .superRefine((value, context) => {
    if (value.product.primaryImage) {
      let host: string;
      try {
        host = new URL(value.product.primaryImage.url).hostname;
      } catch {
        return;
      } // La referencia inválida ya tiene un issue del esquema de imagen.
      if (
        !host.includes(".") ||
        host.includes(":") ||
        /^\d+(?:\.\d+){3}$/.test(host) ||
        /\.(?:local|internal|localhost)$/.test(host)
      ) {
        context.addIssue({
          code: "custom",
          path: ["product", "primaryImage"],
          message: "Usa una imagen en un alojamiento HTTPS público",
        });
      }
    }
    const ids = value.variants.flatMap((item) => (item.id ? [item.id] : []));
    const skus = value.variants.map((item) => item.sku);
    if (new Set(ids).size !== ids.length || new Set(skus).size !== skus.length) {
      context.addIssue({ code: "custom", message: "Hay variantes duplicadas" });
    }
    if (!value.id && ids.length) {
      context.addIssue({ code: "custom", message: "Un producto nuevo no admite variantes ajenas" });
    }
    if (
      value.product.status === "published" &&
      (!value.product.primaryImage || !value.variants.some((variant) => variant.isActive))
    ) {
      context.addIssue({
        code: "custom",
        message: "Publicar requiere fotografía y una variante activa",
      });
    }
  });

export type AdminProductSave = z.infer<typeof adminProductSaveSchema>;
