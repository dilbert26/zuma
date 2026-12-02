import { z } from "zod";
import {
  updateRowSchema,
  updateSnapshotSchema,
  type UpdateRow,
  type UpdateSnapshot,
  updateRevision,
  reviewUpdateRows,
} from "./update-sheet.ts";
import { reviewRecord, type ReviewRecord } from "./commercial-review.ts";
import { digest } from "./import-manifest.ts";
import { PROVISIONAL_PLACEHOLDER_KEY } from "../../config/provisional-catalog.ts";
import { PHOTO_BASE, PHOTO_BUCKET } from "../../schemas/product-photos.ts";

export const commercialProofSchema = z
  .strictObject({
    sourceId: z.uuid(),
    sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
    identitySha256: z.string().regex(/^[a-f0-9]{64}$/),
    photoId: z.uuid().nullable(),
    photoSha256: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .nullable(),
  })
  .refine((p) => (p.photoId === null) === (p.photoSha256 === null));
export type CommercialProof = z.infer<typeof commercialProofSchema>;
export const confirmedUpdateSchema = z
  .strictObject({
    rows: z
      .array(
        z.strictObject({
          input: updateRowSchema,
          before: updateSnapshotSchema,
          proof: commercialProofSchema.nullable(),
        }),
      )
      .min(1)
      .max(250),
    valuesConfirmed: z.literal(true),
    identityConfirmed: z.boolean(),
    photoConfirmed: z.boolean(),
  })
  .refine(
    (v) =>
      new Set(v.rows.map((r) => r.input.variantId)).size === v.rows.length &&
      new Set(v.rows.map((r) => r.input.operationId)).size === v.rows.length &&
      new Set(v.rows.map((r) => r.input.sku)).size === v.rows.length,
  )
  .refine((v) =>
    v.rows.every(
      (r) =>
        r.input.variantId === r.before.variantId &&
        r.input.sku === r.before.sku &&
        r.input.revision === updateRevision(r.before) &&
        commercialBlocker(r.input, r.before, r.proof) === null &&
        (r.input.intent !== "COMERCIAL" ||
          (v.identityConfirmed && (r.proof?.photoId === null || v.photoConfirmed))),
    ),
  )
  .refine((v) => {
    try {
      return v.rows.every((r) => reviewUpdateRows([r.input], [r.before]).length === 1);
    } catch {
      return false;
    }
  });
export type ConfirmedUpdate = z.infer<typeof confirmedUpdateSchema>;

export function commercialProof(
  current: UpdateSnapshot,
  raw: ReviewRecord | undefined,
  verifiedPhoto: boolean,
): CommercialProof | null {
  if (!raw || raw.product_id !== current.productId || !current.active) {
    return null;
  }
  const review = reviewRecord(raw);
  if (review.issues.length || !review.taxonomyActive || current.label !== review.proposedLabel) {
    return null;
  }
  const placeholder = `${PHOTO_BASE}/object/public/${PHOTO_BUCKET}/${PROVISIONAL_PLACEHOLDER_KEY}`;
  const hasAuthenticPhoto = verifiedPhoto && review.photo !== null;
  if (
    !hasAuthenticPhoto &&
    raw.primary_image_url !== null &&
    raw.primary_image_url !== placeholder
  ) {
    return null;
  }
  return {
    sourceId: raw.source_id,
    sourceSha256: raw.request_sha256,
    identitySha256: digest({
      name: raw.name,
      brandId: raw.brand_id,
      categoryId: raw.category_id,
      label: current.label,
      mode: current.mode,
    }),
    photoId: hasAuthenticPhoto ? review.photo!.id : null,
    photoSha256: hasAuthenticPhoto ? review.photo!.sha256 : null,
  };
}
export function commercialBlocker(
  row: UpdateRow,
  current: UpdateSnapshot,
  proof: CommercialProof | null,
): string | null {
  if (current.mode === "stock" && (current.physical === null || current.reserved === null)) {
    return "La variante de stock requiere un saldo de inventario válido antes de actualizarse";
  }
  if (row.intent === "PRUEBA") {
    return current.dataState === "COMERCIAL_DEFINITIVO"
      ? "Una variante definitiva no puede recibir datos PRUEBA"
      : null;
  }
  if (
    row.price === null ||
    row.cost === null ||
    (current.mode === "stock" && row.physical === null)
  ) {
    return "COMERCIAL requiere precio, costo y stock físico explícitos; no hereda valores provisionales";
  }
  if (current.dataState === "PROVISIONAL_DE_PRUEBA" && (current.reserved ?? 0) !== 0) {
    return "Resuelve las reservas de prueba antes de aprobar existencias reales";
  }
  if (!proof) {
    return "Requiere identidad documental, presentación y taxonomías activas. Una imagen presente debe estar verificada o ser el marcador provisional autorizado";
  }
  return null;
}
export function definitiveUpdateMatches(
  current: UpdateSnapshot,
  proof: CommercialProof | null,
  event: { intent: string; after_data: unknown; proof: unknown },
) {
  const after = updateSnapshotSchema.safeParse(event.after_data),
    evidence = commercialProofSchema.safeParse(event.proof);
  return (
    event.intent === "COMERCIAL" &&
    after.success &&
    after.data.dataState === "COMERCIAL_DEFINITIVO" &&
    evidence.success &&
    proof !== null &&
    evidence.data.sourceId === proof.sourceId &&
    evidence.data.sourceSha256 === proof.sourceSha256 &&
    evidence.data.identitySha256 === proof.identitySha256 &&
    after.data.variantId === current.variantId &&
    after.data.sku === current.sku &&
    after.data.price === current.price &&
    after.data.cost === current.cost &&
    after.data.mode === current.mode
  );
}
