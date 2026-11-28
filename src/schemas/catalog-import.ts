import { z } from "zod";

const text = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u);
const nullableText = (max: number) => text(max).nullable();
export const sourceHashSchema = z.string().regex(/^[a-f0-9]{64}$/);
const quantity = z
  .string()
  .regex(/^(?:[1-9]\d{0,7}(?:\.\d{1,3})?|0\.\d{1,3})$/)
  .refine((v) => Number(v) > 0);
export const contentSchema = z.strictObject({
  value: quantity,
  unit: z.enum(["ml", "L", "g", "kg"]),
});
const dimensionsSchema = z
  .strictObject({
    unit: z.literal("cm"),
    asPrinted: text(200).optional(),
    width: quantity.optional(),
    height: quantity.optional(),
    depth: quantity.optional(),
    diameter: quantity.optional(),
  })
  .refine((v) => Object.keys(v).length > 1);
export const commercialSpecificationsSchema = z
  .strictObject({
    kind: z.enum(["individual", "variant", "set", "kit"]),
    saleUnit: z.enum(["unit", "pair", "set", "kit"]),
    netContent: contentSchema.nullable(),
    additionalDeclaredContents: z.array(contentSchema).max(4).default([]),
    pieces: z.number().int().min(1).max(10000).nullable(),
    dimensions: dimensionsSchema.nullable(),
    presentation: nullableText(200),
    variant: nullableText(160),
    family: nullableText(160),
    subcategory: nullableText(160),
    material: nullableText(300),
    components: z
      .array(
        z.strictObject({
          name: text(200),
          code: z
            .string()
            .regex(/^\d{5,10}$/)
            .nullable(),
          quantity: z.number().int().min(1).max(1000),
          netContent: contentSchema.nullable(),
          gift: z.boolean(),
        }),
      )
      .max(30),
  })
  .superRefine((v, ctx) => {
    if ((v.kind === "set" || v.kind === "kit") && v.netContent !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["netContent"],
        message: "No sumar el contenido de un conjunto",
      });
    }
    if ((v.kind === "set" && v.saleUnit !== "set") || (v.kind === "kit" && v.saleUnit !== "kit")) {
      ctx.addIssue({ code: "custom", path: ["saleUnit"], message: "Unidad de venta incoherente" });
    }
  });
const cents = z.string().regex(/^(?:0|[1-9]\d{0,11})$/);
export const historicalPriceSchema = z.strictObject({
  currency: z.literal("BOB"),
  regularCents: cents.nullable(),
  campaignCents: cents.nullable(),
  kind: z.enum(["individual", "set", "from", "quantity", "conditional", "not_shown"]),
  basis: z.enum(["per_item", "bundle_total", "per_item_when_quantity", "from", "unspecified"]),
  minimumQuantity: z.number().int().min(2).max(1000).nullable(),
  conditions: nullableText(2000),
  campaign: z.literal("2026-18"),
  page: z.number().int().min(1).max(1000),
  documentSha256: sourceHashSchema,
});
export const catalogSourceItemSchema = z
  .strictObject({
    brand: z.enum(["esika", "cyzone", "lbel"]),
    code: z.string().regex(/^\d{5,10}$/),
    name: text(200),
    category: z.enum([
      "perfumes",
      "maquillaje",
      "cuidado-facial",
      "cuidado-corporal",
      "cuidado-capilar",
      "accesorios",
      "joyeria",
      "sets",
    ]),
    description: z
      .string()
      .max(4000)
      .refine((v) => !/[\x00]/.test(v)),
    specifications: commercialSpecificationsSchema,
    prices: z.array(historicalPriceSchema).min(1).max(30),
    sources: z
      .array(
        z.strictObject({
          document: z.enum(["esika_202618.pdf", "cyzone_202618.pdf", "lbel_202618.pdf"]),
          documentSha256: sourceHashSchema,
          page: z.number().int().min(1).max(1000),
          originalSha256: sourceHashSchema,
        }),
      )
      .min(1)
      .max(30),
    confidence: z.enum(["high", "medium", "low"]),
    review: z.strictObject({
      state: z.enum(["verified", "pending", "conflict"]),
      method: z.literal("visual-original-and-ocr"),
      notes: text(2000),
    }),
    photo: z
      .strictObject({
        sourcePage: z.number().int().min(1).max(1000),
        originalSha256: sourceHashSchema,
        crop: z.tuple([
          z.number().int().min(0),
          z.number().int().min(0),
          z.number().int().positive(),
          z.number().int().positive(),
        ]),
        sha256: sourceHashSchema,
        file: z.string().regex(/^[a-z]+\/[a-f0-9]{64}\.webp$/),
        associationVerified: z.literal(true),
      })
      .nullable(),
  })
  .superRefine((v, ctx) => {
    if (
      v.sources.some((s) => s.document !== `${v.brand}_202618.pdf`) ||
      v.prices.some(
        (p) => !v.sources.some((s) => s.page === p.page && s.documentSha256 === p.documentSha256),
      ) ||
      (v.photo &&
        !v.sources.some(
          (s) => s.page === v.photo!.sourcePage && s.originalSha256 === v.photo!.originalSha256,
        ))
    ) {
      ctx.addIssue({ code: "custom", message: "Las evidencias no corresponden al artículo" });
    }
    if (v.review.state === "verified" && v.confidence !== "high") {
      ctx.addIssue({ code: "custom", message: "La confianza no permite importar" });
    }
  });
export type CatalogSourceItem = z.infer<typeof catalogSourceItemSchema>;
