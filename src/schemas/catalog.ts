import { z } from "zod";
import { parseCents } from "../services/pricing/money.ts";

const name = (maximum: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(maximum)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u, "Nombre inválido");
const slug = z
  .string()
  .max(100)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*(?![\s\S])/);
const id = z.uuid().toLowerCase();

export const productStatusSchema = z.enum(["draft", "published", "disabled"]);
export const availabilityModeSchema = z.enum(["stock", "on_request"]);
export const centsSchema = z.string().refine((value) => {
  try {
    parseCents(value);
    return true;
  } catch {
    return false;
  }
}, "Importe en centavos inválido");

// Es una referencia, no una validación del archivo ni autorización para descargar su URL.
const imageUrl = z
  .string()
  .max(2048)
  .refine((value) => {
    if (/[\s\\\p{Cc}\p{Cf}]/u.test(value)) {
      return false;
    }
    try {
      const url = new URL(value);
      return (
        url.protocol === "https:" &&
        url.hostname.length > 0 &&
        url.username === "" &&
        url.password === "" &&
        url.search === "" &&
        url.hash === ""
      );
    } catch {
      return false;
    }
  }, "Se requiere una referencia HTTPS estable sin credenciales ni parámetros");

export const imageReferenceSchema = z.strictObject({ url: imageUrl, alt: name(200) });
export const catalogIdSchema = id;
export const brandInputSchema = z.strictObject({
  name: name(120),
  slug,
  isActive: z.boolean().default(true),
});
export const categoryInputSchema = z.strictObject({
  name: name(120),
  slug,
  isActive: z.boolean().default(true),
});
export const brandSchema = brandInputSchema.extend({ id });
export const categorySchema = categoryInputSchema.extend({ id });

export const productInputSchema = z.strictObject({
  name: name(200),
  slug,
  description: z
    .string()
    .trim()
    .max(4000)
    .refine((value) => !value.includes("\0"), "Descripción inválida")
    .default(""),
  brandId: id.nullable().default(null),
  categoryId: id,
  status: productStatusSchema.default("draft"),
  isFeatured: z.boolean().default(false),
  primaryImage: imageReferenceSchema.nullable().default(null),
});

export const variantInputSchema = z.strictObject({
  sku: z
    .string()
    .trim()
    .toUpperCase()
    .max(64)
    .regex(/^[A-Z0-9]+(?:[-._][A-Z0-9]+)*$/),
  label: name(120),
  acquisitionCostCents: centsSchema,
  regularPriceCents: centsSchema.refine((value) => value !== "0", "El precio debe ser positivo"),
  availabilityMode: availabilityModeSchema,
  isActive: z.boolean().default(true),
});

export const productSchema = productInputSchema.extend({ id });
export const variantSchema = variantInputSchema.extend({ id, productId: id });

/** Agregado administrativo: nunca enviarlo directamente a componentes cliente. */
export const adminCatalogProductSchema = productSchema
  .extend({
    brand: brandSchema.nullable(),
    category: categorySchema,
    variants: z.array(variantSchema).max(1000),
  })
  .superRefine((product, context) => {
    if (product.brandId !== (product.brand?.id ?? null)) {
      context.addIssue({ code: "custom", path: ["brandId"], message: "Marca incoherente" });
    }
    if (product.categoryId !== product.category.id) {
      context.addIssue({ code: "custom", path: ["categoryId"], message: "Categoría incoherente" });
    }
    const ids = new Set<string>();
    const skus = new Set<string>();
    for (const [index, variant] of product.variants.entries()) {
      if (variant.productId !== product.id || ids.has(variant.id) || skus.has(variant.sku)) {
        context.addIssue({
          code: "custom",
          path: ["variants", index],
          message: "Variante ajena o duplicada",
        });
      }
      ids.add(variant.id);
      skus.add(variant.sku);
    }
    if (
      product.status === "published" &&
      (!product.primaryImage || !product.variants.some((variant) => variant.isActive))
    ) {
      context.addIssue({
        code: "custom",
        path: ["status"],
        message: "Publicar requiere fotografía y al menos una variante activa",
      });
    }
  });

export type AdminCatalogProduct = z.infer<typeof adminCatalogProductSchema>;

// Contrato de lectura pública: rechaza columnas privadas incluso si cambia el SQL.
export const publicProductSchema = z.strictObject({
  id,
  name: name(200),
  slug,
  description: z.string().max(4000),
  currency: z.literal("BOB"),
  isFeatured: z.boolean(),
  brand: z.strictObject({ id, name: name(120), slug }).nullable(),
  category: z.strictObject({ id, name: name(120), slug }),
  primaryImage: imageReferenceSchema,
  images: z.array(imageReferenceSchema).max(8).optional(),
  variants: z
    .array(
      z.strictObject({
        id,
        sku: variantInputSchema.shape.sku,
        label: name(120),
        regularPriceCents: variantInputSchema.shape.regularPriceCents,
        availabilityMode: availabilityModeSchema,
      }),
    )
    .min(1)
    .max(1000),
});
