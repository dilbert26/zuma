import { z } from "zod";
import { catalogIdSchema, productInputSchema, variantInputSchema } from "./catalog.ts";
import { MAX_PHOTO_BYTES, MAX_PRODUCT_PHOTOS } from "./product-photos.ts";

export const creationPhotoSchema = z.strictObject({
  id: catalogIdSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().min(1).max(MAX_PHOTO_BYTES),
  mime: z.enum(["image/jpeg", "image/png", "image/webp"]),
  alt: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .regex(/^[^\p{Cc}\p{Cf}]+$/u),
});
export const creationRequestSchema = z
  .strictObject({
    operationId: catalogIdSchema,
    product: productInputSchema.omit({ primaryImage: true }),
    variants: z.array(variantInputSchema).min(1).max(1000),
    photos: z.array(creationPhotoSchema).max(MAX_PRODUCT_PHOTOS),
  })
  .superRefine((value, context) => {
    if (
      new Set(value.photos.map((p) => p.id)).size !== value.photos.length ||
      new Set(value.variants.map((v) => v.sku)).size !== value.variants.length
    ) {
      context.addIssue({ code: "custom", message: "Hay fotografías o variantes duplicadas" });
    }
    if (
      value.product.status === "published" &&
      (!value.photos.length || !value.variants.some((v) => v.isActive))
    ) {
      context.addIssue({
        code: "custom",
        message: "Publicar requiere fotografías y una variante activa",
      });
    }
  });
export const creationStatusSchema = z.strictObject({
  operationId: catalogIdSchema,
  productId: catalogIdSchema,
  state: z.enum(["pending", "completed"]),
});
export const creationResumeSchema = z.strictObject({
  status: creationStatusSchema,
  request: creationRequestSchema.nullable(),
});
export type CreationRequest = z.infer<typeof creationRequestSchema>;
export type CreationPhoto = z.infer<typeof creationPhotoSchema>;
export type CreationStatus = z.infer<typeof creationStatusSchema>;
export type CreationResume = z.infer<typeof creationResumeSchema>;
