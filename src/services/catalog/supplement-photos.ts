import "server-only";
import { createHash } from "node:crypto";
import { z } from "zod";
import type { CatalogSourceItem } from "../../schemas/catalog-import.ts";
import type { ImportPhoto } from "../../repositories/catalog-import.ts";
import type { ProductStorage } from "../../lib/product-storage.ts";
import { CatalogImportError } from "../../repositories/catalog-import.ts";
import { sourceHashSchema } from "../../schemas/catalog-import.ts";

export const photoReviewIssuesSchema = z.array(
  z.strictObject({
    brand: z.enum(["esika", "cyzone", "lbel"]),
    code: z.string().regex(/^\d{5,10}$/),
    page: z.number().int().positive(),
    observedCode: z
      .string()
      .regex(/^\d{5,10}$/)
      .optional(),
    kind: z.enum(["commercial_code_conflict", "content_unit_conflict"]),
    blocksPhoto: z.literal(true),
    blocksCommercialConversion: z.literal(true),
    note: z.string().min(10).max(1000),
  }),
);

export const supplementalPhotoPlanSchema = z
  .strictObject({
    campaign: z.literal("2026-18"),
    baseManifestSha256: sourceHashSchema,
    entries: z
      .array(
        z.strictObject({
          brand: z.enum(["esika", "cyzone", "lbel"]),
          code: z.string().regex(/^\d{5,10}$/),
          page: z.number().int().positive(),
          identityPage: z.number().int().positive().optional(),
          crop: z.tuple([
            z.number().int().nonnegative(),
            z.number().int().nonnegative(),
            z.number().int().positive(),
            z.number().int().positive(),
          ]),
          polygon: z
            .array(z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]))
            .min(3)
            .max(64)
            .optional(),
          status: z.enum(["candidate", "approved", "rejected"]),
          note: z.string().min(10).max(1000).optional(),
        }),
      )
      .min(1)
      .max(1500),
  })
  .superRefine((plan, ctx) => {
    const keys = plan.entries.map((e) => e.brand + ":" + e.code);
    if (new Set(keys).size !== keys.length) {
      ctx.addIssue({ code: "custom", message: "Referencia repetida en el lote" });
    }
    if (plan.entries.some((e) => e.status !== "candidate" && !e.note)) {
      ctx.addIssue({ code: "custom", message: "La decisión visual requiere evidencia" });
    }
  });
export type SupplementalClaim = {
  productId: string;
  photoId: string;
  key: string;
  attached: boolean;
};
export interface SupplementalPhotoStore {
  reserve(item: CatalogSourceItem, photo: ImportPhoto): Promise<SupplementalClaim>;
  attach(item: CatalogSourceItem, photo: ImportPhoto, claim: SupplementalClaim): Promise<boolean>;
}

/** I/O externo entre dos transacciones breves. Ninguna operación borra objetos.
 * Ante POST incierto, solo se consulta; jamás se vuelve a subir a ciegas. */
export async function supplementPhoto(
  store: SupplementalPhotoStore,
  storage: ProductStorage,
  item: CatalogSourceItem,
  photo: ImportPhoto,
) {
  if (
    item.review.state !== "verified" ||
    item.confidence !== "high" ||
    photo.bytes !== photo.data.length ||
    createHash("sha256").update(photo.data).digest("hex") !== photo.sha256
  ) {
    throw new CatalogImportError("integrity_failed");
  }
  const claim = await store.reserve(item, photo);
  if (!(await storage.verifyIfPresent(claim.key, photo.sha256, photo.bytes))) {
    if (claim.attached) {
      throw new CatalogImportError("integrity_failed");
    }
    try {
      await storage.upload(claim.key, photo.data);
    } catch {
      if (!(await storage.verifyIfPresent(claim.key, photo.sha256, photo.bytes))) {
        throw new CatalogImportError("integrity_failed");
      }
    }
  }
  await storage.verify(claim.key, photo.sha256, photo.bytes);
  return { created: await store.attach(item, photo, claim), photoId: claim.photoId };
}
