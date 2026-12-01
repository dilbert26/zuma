import { z } from "zod";
import { digest } from "./import-manifest.ts";
import { supplementalPhotoPlanSchema } from "./supplement-photos.ts";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const point = z.tuple([z.number().int().nonnegative(), z.number().int().nonnegative()]);
const automatedValidationSchema = z.strictObject({
  method: z.literal("automated_visual"),
  agent: z.literal("codex"),
  confidence: z.enum(["high", "insufficient"]),
  identityEvidence: z.string().min(20).max(800),
  visualEvidence: z.string().min(20).max(800),
  normalizedSha256: hash,
});
const decisionSchema = z.strictObject({
  productId: z.uuid(),
  brand: z.enum(["esika", "cyzone", "lbel"]),
  code: z.string().regex(/^\d{5,10}$/),
  sourceHash: hash,
  revision: hash,
  outcome: z.enum(["approved", "rejected", "external_required"]),
  page: z.number().int().positive(),
  identityPage: z.number().int().positive(),
  originalSha256: hash,
  reviewedAt: z.iso.datetime(),
  crop: z
    .tuple([
      z.number().int().nonnegative(),
      z.number().int().nonnegative(),
      z.number().int().positive(),
      z.number().int().positive(),
    ])
    .nullable(),
  polygon: z.array(point).min(3).max(64).optional(),
  note: z
    .string()
    .trim()
    .min(10)
    .max(800)
    .refine((s) => !/[\u0000-\u001f\u007f]/.test(s)),
  checks: z.strictObject({
    identity: z.boolean(),
    presentation: z.boolean(),
    variant: z.boolean(),
    completeSet: z.boolean(),
    crossPage: z.boolean(),
  }),
  examinedPages: z.array(z.number().int().positive()).max(160),
  validation: automatedValidationSchema.optional(),
});
export const photoReviewDocumentSchema = z.strictObject({
  schemaVersion: z.literal(1),
  campaign: z.literal("2026-18"),
  projectRef: z.literal("emdbwbiybqbotwdtlula"),
  baseManifestSha256: hash,
  datasetSha256: hash,
  decisions: z.array(decisionSchema).min(1).max(1077),
});
export interface PhotoReviewRecord {
  productId: string;
  brand: string;
  code: string;
  sourceHash: string;
  revision: string;
  authentic: boolean;
  pages: number[];
  photoBlocked: boolean;
}
export interface PhotoReviewContext {
  baseManifestSha256: string;
  datasetSha256: string;
  results: PhotoReviewRecord[];
  pageIndex: {
    brand: string;
    page: number;
    originalSha256: string;
    width: number;
    height: number;
  }[];
}
export class PhotoReviewError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super("La revisión fotográfica no superó la validación");
    this.reason = reason;
  }
}
/** Un documento de revisión nunca autoriza sustituir una fotografía existente.
 * La asociación final reutiliza los controles transaccionales del importador. */
export function reviewedPhotoPlan(input: unknown, context: PhotoReviewContext) {
  const parsed = photoReviewDocumentSchema.safeParse(input);
  if (!parsed.success) {
    throw new PhotoReviewError("review_format_invalid");
  }
  const document = parsed.data;
  if (document.baseManifestSha256 !== context.baseManifestSha256) {
    throw new PhotoReviewError("review_snapshot_changed");
  }
  // Una asociación en otro producto no invalida todo el lote. Cada referencia
  // se vincula a su revisión exacta y se vuelve a comprobar individualmente.
  const seen = new Set<string>();
  const entries = [];
  for (const decision of document.decisions) {
    if (seen.has(decision.productId)) {
      throw new PhotoReviewError("review_duplicate_product");
    }
    seen.add(decision.productId);
    const record = context.results.find((r) => r.productId === decision.productId);
    if (
      !record ||
      record.brand !== decision.brand ||
      record.code !== decision.code ||
      record.sourceHash !== decision.sourceHash ||
      record.revision !== decision.revision
    ) {
      throw new PhotoReviewError("review_identity_changed");
    }
    const page = context.pageIndex.find(
      (p) => p.brand === record.brand && p.page === decision.page,
    );
    if (
      !page ||
      page.originalSha256 !== decision.originalSha256 ||
      !record.pages.includes(decision.identityPage)
    ) {
      throw new PhotoReviewError("review_source_invalid");
    }
    const crossPage = !record.pages.includes(decision.page);
    if (decision.crop) {
      const [x, y, w, h] = decision.crop;
      if (
        x + w > page.width ||
        y + h > page.height ||
        w > 2048 ||
        h > 2048 ||
        decision.polygon?.some(([a, b]) => a > w || b > h)
      ) {
        throw new PhotoReviewError("review_crop_invalid");
      }
    } else if (decision.polygon) {
      throw new PhotoReviewError("review_crop_invalid");
    }
    if (
      decision.examinedPages.some((p) => !record.pages.includes(p)) ||
      new Set(decision.examinedPages).size !== decision.examinedPages.length
    ) {
      throw new PhotoReviewError("review_pages_invalid");
    }
    if (
      decision.outcome === "external_required" &&
      (decision.examinedPages.length !== record.pages.length ||
        !record.pages.every((p) => decision.examinedPages.includes(p)))
    ) {
      throw new PhotoReviewError("review_sources_not_examined");
    }
    if (decision.outcome !== "approved") {
      continue;
    }
    if (record.authentic) {
      throw new PhotoReviewError("review_existing_photo_protected");
    }
    if (record.photoBlocked) {
      throw new PhotoReviewError("review_documental_conflict");
    }
    if (decision.validation && decision.validation.confidence !== "high") {
      throw new PhotoReviewError("review_automated_evidence_insufficient");
    }
    if (decision.validation && !decision.note.startsWith("VALIDACIÓN AUTOMATIZADA")) {
      throw new PhotoReviewError("review_automated_label_required");
    }
    if (
      !decision.crop ||
      !decision.checks.identity ||
      !decision.checks.presentation ||
      !decision.checks.variant ||
      !decision.checks.completeSet ||
      (crossPage && !decision.checks.crossPage)
    ) {
      throw new PhotoReviewError("review_confirmation_required");
    }
    entries.push({
      brand: decision.brand,
      code: decision.code,
      page: decision.page,
      identityPage: decision.identityPage,
      crop: decision.crop,
      ...(decision.polygon ? { polygon: decision.polygon } : {}),
      status: "approved" as const,
      note: decision.note + " · Revisión " + digest(document),
    });
  }
  if (entries.length > 25) {
    throw new PhotoReviewError("review_batch_too_large");
  }
  return {
    document,
    reviewSha256: digest(document),
    approved: entries.length,
    plan: entries.length
      ? supplementalPhotoPlanSchema.parse({
          campaign: document.campaign,
          baseManifestSha256: document.baseManifestSha256,
          entries,
        })
      : null,
  };
}
