import { z } from "zod";
import { centsSchema } from "./catalog.ts";

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
export const BOLIVIA = { country: "BO", currency: "BOB", symbol: "Bs" } as const;
export const BOLIVIA_DEPARTMENTS = [
  "Beni",
  "Chuquisaca",
  "Cochabamba",
  "La Paz",
  "Oruro",
  "Pando",
  "Potosí",
  "Santa Cruz",
  "Tarija",
] as const;
export const shippingQuotationSchema = z.strictObject({
  feeCents: centsSchema,
  leadTime: text(300).min(3),
});
/** Datos públicos del vendedor y constancias documentales, nunca credenciales. */
export const sellerProfileSchema = z.strictObject({
  country: z.literal("BO"),
  currency: z.literal("BOB"),
  legalName: text(200),
  address: text(500),
  taxIdentifier: text(40),
  billingInstructions: text(1000),
  serviceHours: text(300),
  complaintsEmail: z.union([z.literal(""), z.email().max(254)]),
  consumerReview: text(1000),
  taxReview: text(1000),
  cosmeticsReview: text(1000),
  policiesApproved: z.boolean(),
});
export const emptySellerProfile = sellerProfileSchema.parse({
  country: "BO",
  currency: "BOB",
  legalName: "",
  address: "",
  taxIdentifier: "",
  billingInstructions: "",
  serviceHours: "",
  complaintsEmail: "",
  consumerReview: "",
  taxReview: "",
  cosmeticsReview: "",
  policiesApproved: false,
});
export type SellerProfile = z.infer<typeof sellerProfileSchema>;
export const fulfillmentActionSchema = z.strictObject({
  operationId: z.uuid(),
  orderId: z.uuid(),
  action: z.enum(["payment_review", "preparing", "delivered"]),
  note: text(1000).min(3),
});
