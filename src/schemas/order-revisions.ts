import { z } from "zod";
import { cartSchema, receiptRequestSchema } from "./commerce.ts";
import { shippingQuotationSchema } from "./bolivia.ts";
const note = z
  .string()
  .trim()
  .min(3)
  .max(2000)
  .refine((v) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v));
export const revisionSchema = z.strictObject({
  operationId: z.uuid(),
  orderId: z.uuid(),
  lines: cartSchema,
  deliveryId: z.uuid(),
  paymentId: z.uuid(),
  reason: note,
  shipping: shippingQuotationSchema.optional(),
});
export const revisionAcceptanceSchema = z.strictObject({
  operationId: z.uuid(),
  orderId: z.uuid(),
  revisionId: z.uuid(),
  agreement: note,
});
export const customerRevisionSchema = receiptRequestSchema.extend({ revisionId: z.uuid() });
export const privacyRequestSchema = receiptRequestSchema.extend({
  requestOperationId: z.uuid(),
  kind: z.enum(["access", "correction", "deletion", "withdrawal"]),
  request: note,
});
export const privacyResolutionSchema = z.strictObject({
  id: z.uuid(),
  resolution: note,
  operationId: z.uuid(),
});
export const administrativePrivacySchema = z.strictObject({
  orderId: z.uuid(),
  operationId: z.uuid(),
  kind: privacyRequestSchema.shape.kind,
  request: privacyRequestSchema.shape.request,
});
