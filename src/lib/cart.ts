import { z } from "zod";
import { cartLineSchema, cartSchema, type CartLine } from "../schemas/commerce.ts";

/** Recuperar un pedido nunca debe vaciar una selección diferente. */
export function cartMatchesReceipt(
  cart: readonly CartLine[],
  lines: readonly { variantId: string; quantity: number }[],
) {
  try {
    const ordered = (value: CartLine[]) =>
      JSON.stringify(value.sort((a, b) => a.variantId.localeCompare(b.variantId)));
    return (
      ordered(cartSchema.parse(cart)) ===
      ordered(cartSchema.parse(lines.map(({ variantId, quantity }) => ({ variantId, quantity }))))
    );
  } catch {
    return false;
  }
}

export const CART_DAYS = 30,
  CART_KEY = "zuma.cart.v1",
  RECEIPT_KEY = "zuma.receipt.v1";
const storedSchema = z
  .strictObject({ updatedAt: z.number().int().positive(), lines: z.array(cartLineSchema).max(50) })
  .refine((v) => new Set(v.lines.map((l) => l.variantId)).size === v.lines.length);
export function readCart(value: string | null, now = Date.now()): CartLine[] {
  try {
    const stored = storedSchema.parse(JSON.parse(value ?? "null"));
    if (stored.updatedAt > now || now - stored.updatedAt > CART_DAYS * 86400000) {
      return [];
    }
    return stored.lines;
  } catch {
    return [];
  }
}
export function writeCart(lines: CartLine[], now = Date.now()) {
  return JSON.stringify(storedSchema.parse({ updatedAt: now, lines }));
}
export function changeCart(lines: CartLine[], variantId: string, quantity: number) {
  const line = cartLineSchema.parse({ variantId, quantity: quantity === 0 ? 1 : quantity });
  if (quantity === 0) {
    return lines.filter((l) => l.variantId !== variantId);
  }
  const next = lines.some((l) => l.variantId === line.variantId)
    ? lines.map((l) => (l.variantId === line.variantId ? line : l))
    : [...lines, line];
  if (next.length > 50) {
    throw new Error("El carrito admite hasta 50 variantes");
  }
  return next;
}
export interface ReceiptReference {
  operationId: string;
  receiptKey: string;
  expiresAt: number;
  status: "pending" | "registered";
  cart: CartLine[];
}
export function readReceipt(value: string | null, now = Date.now()): ReceiptReference | null {
  try {
    const v = z
      .strictObject({
        operationId: z.uuid(),
        receiptKey: z.string().regex(/^[a-f0-9]{64}$/),
        expiresAt: z.number().int().positive(),
        status: z.enum(["pending", "registered"]),
        cart: z.array(cartLineSchema).max(50),
      })
      .parse(JSON.parse(value ?? "null"));
    return v.expiresAt > now && v.expiresAt <= now + CART_DAYS * 86400000 + 60000 ? v : null;
  } catch {
    return null;
  }
}
