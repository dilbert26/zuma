import { z } from "zod";
import { catalogIdSchema, imageReferenceSchema } from "./catalog.ts";

export const MAX_PHOTO_BYTES = 5_000_000;
export const MAX_PRODUCT_PHOTOS = 8;
export const PHOTO_MIME_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const PHOTO_BUCKET = "zuma-product-images";
export const PHOTO_BASE = "https://emdbwbiybqbotwdtlula.supabase.co/storage/v1";
export const photoKeySchema = z.string().regex(/^products\/[a-f0-9-]{36}\/[a-f0-9-]{36}\.webp$/);
export const photoRecordSchema = z.strictObject({
  id: catalogIdSchema,
  productId: catalogIdSchema,
  objectKey: photoKeySchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  bytes: z.number().int().min(1).max(MAX_PHOTO_BYTES),
  width: z.number().int().min(1).max(2048),
  height: z.number().int().min(1).max(2048),
  state: z.enum(["pending", "attached", "deleting"]),
  position: z
    .number()
    .int()
    .min(0)
    .max(MAX_PRODUCT_PHOTOS - 1)
    .nullable(),
  alt: imageReferenceSchema.shape.alt,
});
export type PhotoRecord = z.infer<typeof photoRecordSchema>;
export const photoOrderSchema = z.strictObject({
  ids: z
    .array(catalogIdSchema)
    .max(MAX_PRODUCT_PHOTOS)
    .refine((ids) => new Set(ids).size === ids.length),
});
export function photoUrl(key: string) {
  const production = process.env.ZUMA_ENVIRONMENT === "production";
  const reference = production
    ? z
        .string()
        .regex(/^[a-z]{20}$/)
        .parse(process.env.ZUMA_PRODUCTION_PROJECT_REF)
    : "emdbwbiybqbotwdtlula";
  return `https://${reference}.supabase.co/storage/v1/object/public/${PHOTO_BUCKET}/${photoKeySchema.parse(key)}`;
}

export function isDevelopmentStorageReference(url: string) {
  return (
    new URL(url).hostname ===
    new URL(
      photoUrl(
        "products/00000000-0000-4000-8000-000000000000/00000000-0000-4000-8000-000000000000.webp",
      ),
    ).hostname
  );
}
export type PhotoView = Pick<PhotoRecord, "id" | "alt" | "position" | "state"> & { url: string };
export type ImageReference = z.infer<typeof imageReferenceSchema>;
export type PhotoGallery = {
  photos: PhotoView[];
  primaryImage: z.infer<typeof imageReferenceSchema> | null;
};

export const photoGallerySchema = z.strictObject({
  photos: z
    .array(
      z.strictObject({
        id: catalogIdSchema,
        alt: imageReferenceSchema.shape.alt,
        state: z.enum(["pending", "attached", "deleting"]),
        position: z
          .number()
          .int()
          .min(0)
          .max(MAX_PRODUCT_PHOTOS - 1)
          .nullable(),
        url: imageReferenceSchema.shape.url,
      }),
    )
    .max(MAX_PRODUCT_PHOTOS),
  primaryImage: imageReferenceSchema.nullable(),
});
