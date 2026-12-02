import { z } from "zod";
import {
  inventoryAdjustmentSchema,
  orderActionSchema,
  paymentConfirmationSchema,
} from "../schemas/commerce.ts";
import { revisionSchema, revisionAcceptanceSchema } from "../schemas/order-revisions.ts";
import { fulfillmentActionSchema } from "../schemas/bolivia.ts";
const pendingSchema = z.strictObject({
  operationId: z.uuid(),
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
async function fingerprint(value: unknown) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
export async function adminPost(action: string, value: unknown) {
  const response = await fetch("/api/admin/commerce/" + action, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value),
    cache: "no-store",
    credentials: "same-origin",
    redirect: "error",
    signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  if (!response.ok) {
    throw new Error(
      typeof result.error === "string" ? result.error : "No se confirmó la operación",
    );
  }
  return result;
}
/** Solo UUID y huella en sessionStorage: no notas, importes privados, datos personales o credenciales. */
export async function financialCommand(
  action:
    | "inventory"
    | "order"
    | "payment-confirmation"
    | "order-revision"
    | "revision-acceptance"
    | "fulfillment",
  targetId: string,
  value: Record<string, unknown>,
) {
  const key = `zuma.admin.operation.${action}.${targetId}`,
    raw = sessionStorage.getItem(key);
  let pending = raw ? pendingSchema.parse(JSON.parse(raw)) : null;
  const operationId = pending?.operationId ?? crypto.randomUUID();
  const schema = {
    inventory: inventoryAdjustmentSchema,
    order: orderActionSchema,
    "payment-confirmation": paymentConfirmationSchema,
    "order-revision": revisionSchema,
    "revision-acceptance": revisionAcceptanceSchema,
    fulfillment: fulfillmentActionSchema,
  }[action];
  const input = schema.parse({ ...value, operationId }),
    digest = await fingerprint(input);
  if (pending && pending.fingerprint !== digest) {
    const status = await adminPost("operation-status", {
      action,
      targetId,
      operationId: pending.operationId,
    });
    if (status.applied === true) {
      sessionStorage.removeItem(key);
      return { recovered: true };
    }
    pending = { ...pending, fingerprint: digest };
  }
  pending ??= { operationId, fingerprint: digest };
  sessionStorage.setItem(key, JSON.stringify(pending));
  await adminPost(action, input);
  sessionStorage.removeItem(key);
  return { recovered: false };
}
