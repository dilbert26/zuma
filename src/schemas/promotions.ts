import { z } from "zod";
import { centsSchema } from "./catalog.ts";

const title = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
export const promotionSchema = z
  .strictObject({
    id: z.uuid(),
    operationId: z.uuid(),
    expectedVersion: z.number().int().nonnegative(),
    name: title,
    kind: z.enum(["percentage", "special"]),
    value: centsSchema.refine((v) => BigInt(v) > BigInt(0)),
    startsAt: z.iso.datetime(),
    endsAt: z.iso.datetime(),
    perOrderLimit: z.number().int().min(1).max(4950),
    unitLimit: z.number().int().min(1).max(1000000),
    isActive: z.boolean(),
    targets: z
      .array(
        z
          .strictObject({ productId: z.uuid().nullable(), variantId: z.uuid().nullable() })
          .refine((v) => (v.productId === null) !== (v.variantId === null)),
      )
      .min(1)
      .max(100),
  })
  .refine((v) => Date.parse(v.endsAt) > Date.parse(v.startsAt))
  .refine((v) => v.kind !== "percentage" || BigInt(v.value) <= BigInt(99))
  .refine(
    (v) => new Set(v.targets.map((t) => t.productId ?? t.variantId)).size === v.targets.length,
  );

export const promotionSnapshotSchema = z.strictObject({
  id: z.uuid(),
  version: z.number().int().positive(),
  name: title,
  regularCents: centsSchema,
  units: z.number().int().min(1).max(99),
});
export type PromotionSnapshot = z.infer<typeof promotionSnapshotSchema>;
export interface PricingCampaign {
  id: string;
  version: number;
  name: string;
  kind: "percentage" | "special";
  value: string;
  startsAt: Date;
  endsAt: Date;
  perOrderLimit: number;
  unitLimit: number;
  unitsConsumed: number;
  isActive: boolean;
  productIds: string[];
  variantIds: string[];
}
