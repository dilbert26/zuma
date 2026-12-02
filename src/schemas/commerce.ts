import { z } from "zod";
import { catalogIdSchema, centsSchema, imageReferenceSchema } from "./catalog.ts";
import { promotionSnapshotSchema, type PromotionSnapshot } from "./promotions.ts";

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !/[\p{Cc}\p{Cf}]/u.test(v));
const content = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .refine((v) => !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(v));
export const cartLineSchema = z.strictObject({
  variantId: catalogIdSchema,
  quantity: z.number().int().min(1).max(99),
});
export const cartSchema = z
  .array(cartLineSchema)
  .min(1)
  .max(50)
  .refine((lines) => new Set(lines.map((l) => l.variantId)).size === lines.length);
export const shopConfigurationSchema = z.strictObject({
  name: text(120).min(1),
  whatsapp: z.union([z.literal(""), z.string().regex(/^[1-9][0-9]{7,14}$/)]),
  contactEmail: z.union([z.literal(""), z.email().max(254)]),
  city: text(120),
  checkoutEnabled: z.boolean(),
  announcement: text(300),
  heroTitle: text(160).min(1),
  heroText: content(600),
});
export const deliveryMethodSchema = z.strictObject({
  id: catalogIdSchema,
  name: text(120).min(1),
  kind: z.enum(["delivery", "pickup"]),
  instructions: content(2000).min(1),
  feeCents: centsSchema,
  isActive: z.boolean(),
  quoteRequired: z.boolean().optional(),
  leadTime: text(300).min(3).optional(),
  country: z.literal("BO").optional(),
  department: z
    .enum([
      "Beni",
      "Chuquisaca",
      "Cochabamba",
      "La Paz",
      "Oruro",
      "Pando",
      "Potosí",
      "Santa Cruz",
      "Tarija",
    ])
    .optional(),
});
export const paymentDescriptionSchema = z.strictObject({
  id: catalogIdSchema,
  name: text(120).min(1),
  kind: z.enum(["transfer", "qr", "cash"]),
  instructions: content(4000).min(1),
  qrUrl: imageReferenceSchema.shape.url.nullable(),
  isActive: z.boolean(),
});
export const paymentMethodSchema = paymentDescriptionSchema.refine(
  (v) => v.kind !== "qr" || !!v.qrUrl,
  "Configura la imagen QR",
);
export const customerSchema = z.strictObject({
  name: text(160).min(1),
  phone: z
    .string()
    .trim()
    .regex(/^\+?[1-9][0-9]{7,14}$/),
  email: z.union([z.literal(""), z.email().max(254)]),
  address: content(1000),
  city: text(120),
  notes: content(2000),
});
export const quoteRequestSchema = z.strictObject({
  lines: cartSchema,
  deliveryId: catalogIdSchema,
  paymentId: catalogIdSchema,
});
export const checkoutSchema = quoteRequestSchema.extend({
  operationId: catalogIdSchema,
  receiptKey: z.string().regex(/^[a-f0-9]{64}$/),
  quoteSha256: z.string().regex(/^[a-f0-9]{64}$/),
  customer: customerSchema,
  acceptPolicies: z.literal(true),
  promotionalConsent: z.boolean(),
  country: z.literal("BO").optional(),
  department: z
    .enum([
      "Beni",
      "Chuquisaca",
      "Cochabamba",
      "La Paz",
      "Oruro",
      "Pando",
      "Potosí",
      "Santa Cruz",
      "Tarija",
    ])
    .optional(),
});
export const receiptRequestSchema = z.strictObject({
  operationId: catalogIdSchema,
  receiptKey: checkoutSchema.shape.receiptKey,
});
export const orderActionSchema = z.strictObject({
  operationId: catalogIdSchema,
  orderId: catalogIdSchema,
  action: z.enum(["review", "confirm", "cancel", "dispatch", "note"]),
  note: content(2000).min(3),
});
export const inventoryAdjustmentSchema = z
  .strictObject({
    operationId: catalogIdSchema,
    variantId: catalogIdSchema,
    kind: z.enum(["entry", "exit", "adjustment"]),
    quantity: z.number().int().min(0).max(1000000),
    minimum: z.number().int().min(0).max(1000000),
    reason: content(1000).min(3),
  })
  .refine((v) => v.kind === "adjustment" || v.quantity > 0);
export const paymentConfirmationSchema = z.strictObject({
  operationId: catalogIdSchema,
  orderId: catalogIdSchema,
  methodId: catalogIdSchema,
  amountCents: centsSchema.refine((v) => v !== "0"),
  reference: text(500).min(1),
});
export const policyDraftSchema = z.strictObject({
  id: catalogIdSchema,
  slug: z.enum(["privacidad", "condiciones", "entregas", "cancelaciones", "devoluciones"]),
  title: text(160).min(1),
  content: content(30000).min(1),
  publish: z.boolean(),
  operationId: catalogIdSchema,
});
export const publicVariantSchema = z.strictObject({
  id: catalogIdSchema,
  sku: text(64),
  label: text(120),
  regularPriceCents: centsSchema,
  sellingPriceCents: centsSchema.optional(),
  promotionName: text(160).optional(),
  availabilityMode: z.enum(["stock", "on_request"]),
  available: z.number().int().nonnegative().nullable(),
});
export const shopProductSchema = z.strictObject({
  id: catalogIdSchema,
  name: text(200),
  slug: text(100),
  description: content(4000),
  isFeatured: z.boolean(),
  brand: z.strictObject({ id: catalogIdSchema, name: text(120), slug: text(100) }).nullable(),
  category: z.strictObject({ id: catalogIdSchema, name: text(120), slug: text(100) }),
  primaryImage: imageReferenceSchema,
  variants: z.array(publicVariantSchema).min(1),
});
export type ShopProduct = z.infer<typeof shopProductSchema>;
export type CartLine = z.infer<typeof cartLineSchema>;
export type ShopConfiguration = z.infer<typeof shopConfigurationSchema>;
export type DeliveryMethod = z.infer<typeof deliveryMethodSchema>;
export type PaymentMethod = z.infer<typeof paymentMethodSchema>;
export interface QuotedLine {
  variantId: string;
  productName: string;
  label: string;
  sku: string;
  quantity: number;
  unitCents: string;
  totalCents: string;
  availabilityMode: "stock" | "on_request";
  promotion?: PromotionSnapshot | null;
  discountCents?: string;
}
export interface ShopQuote {
  lines: QuotedLine[];
  subtotalCents: string;
  deliveryCents: string;
  totalCents: string;
  sha256: string;
  delivery: DeliveryMethod;
  payment: PaymentMethod;
  policies: { id: string; slug: string; version: number }[];
}

export const cartViewLineSchema = z.strictObject({
  variantId: catalogIdSchema,
  quantity: z.number().int().min(1).max(99),
  name: text(200),
  label: text(120),
  priceCents: centsSchema.nullable(),
  totalCents: centsSchema.nullable().optional(),
  discountCents: centsSchema.optional(),
  available: z.number().int().nonnegative().nullable(),
  canBuy: z.boolean(),
  slug: text(100).nullable(),
  image: imageReferenceSchema.shape.url.nullable(),
  alt: text(200).nullable(),
});
export const quotedLineSchema = z.strictObject({
  variantId: catalogIdSchema,
  productName: text(200),
  label: text(120),
  sku: text(64),
  quantity: z.number().int().min(1).max(99),
  unitCents: centsSchema,
  totalCents: centsSchema,
  availabilityMode: z.enum(["stock", "on_request"]),
  promotion: promotionSnapshotSchema.nullable().optional(),
  discountCents: centsSchema.optional(),
});
export const quoteResponseSchema = z.strictObject({
  lines: z.array(quotedLineSchema).min(1).max(50),
  subtotalCents: centsSchema,
  deliveryCents: centsSchema,
  totalCents: centsSchema,
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  delivery: deliveryMethodSchema,
  payment: paymentDescriptionSchema,
  policies: z.array(
    z.strictObject({ id: catalogIdSchema, slug: text(40), version: z.number().int().positive() }),
  ),
});
export const receiptResponseSchema = z.strictObject({
  id: catalogIdSchema,
  number: text(80),
  status: z.enum(["pending", "confirmed", "dispatched", "cancelled"]),
  totalCents: centsSchema,
  deliveryCents: centsSchema,
  createdAt: z.iso.datetime(),
  payment: paymentDescriptionSchema,
  delivery: deliveryMethodSchema,
  lines: z.array(
    quotedLineSchema.pick({
      variantId: true,
      productName: true,
      label: true,
      quantity: true,
      unitCents: true,
      totalCents: true,
      discountCents: true,
    }),
  ),
  whatsapp: shopConfigurationSchema.shape.whatsapp,
  revision: z.strictObject({ id: z.uuid(), accepted: z.boolean() }).nullable().optional(),
  stage: text(120).optional(),
  paymentEnabled: z.boolean().optional(),
});
export const shopResponseSchemas = {
  cart: z.array(cartViewLineSchema),
  quote: quoteResponseSchema,
  checkout: receiptResponseSchema,
  receipt: receiptResponseSchema,
  "accept-revision": receiptResponseSchema,
  "privacy-request": z.strictObject({ success: z.literal(true) }),
};
export type ShopReceipt = z.infer<typeof receiptResponseSchema>;
