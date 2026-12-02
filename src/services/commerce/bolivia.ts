import {
  emptySellerProfile,
  sellerProfileSchema,
  type SellerProfile,
} from "../../schemas/bolivia.ts";
import type { DeliveryMethod } from "../../schemas/commerce.ts";

export function sellerRequirements(value: unknown): string[] {
  const parsed = sellerProfileSchema.safeParse(value);
  if (!parsed.success) {
    return ["Completa la ficha del vendedor para Bolivia"];
  }
  const v = parsed.data;
  return [
    !v.legalName && "Identidad legal del vendedor",
    !v.address && "Domicilio de atención y reclamaciones",
    !v.billingInstructions && "Procedimiento de facturación",
    !v.serviceHours && "Horario de atención",
    !v.complaintsEmail && "Correo de reclamaciones",
    !v.consumerReview && "Revisión documentada de protección al consumidor",
    !v.taxReview &&
      "Confirmación del régimen tributario, NIT y modalidad de facturación aplicables",
    !v.cosmeticsReview && "Revisión de proveedores, NSO y etiquetado de cosméticos",
    !v.policiesApproved && "Aprobación expresa de las cinco políticas y del canal de reclamaciones",
  ].filter((v): v is string => !!v);
}
export function parseSellerProfile(value: unknown): SellerProfile {
  const result = sellerProfileSchema.safeParse(value);
  return result.success ? result.data : { ...emptySellerProfile };
}
export function shippingAccepted(order: {
  delivery: DeliveryMethod;
  revision?: { acceptedAt: Date | null } | null;
}) {
  return (
    order.delivery.quoteRequired === false &&
    !!order.delivery.leadTime &&
    !!order.revision?.acceptedAt
  );
}
export function paymentAllowed(order: {
  status: string;
  delivery: DeliveryMethod;
  revision?: { acceptedAt: Date | null } | null;
}) {
  return ["confirmed", "dispatched"].includes(order.status) && shippingAccepted(order);
}
export function commercialStage(order: {
  status: string;
  paidCents: string;
  totalCents: string;
  delivery: DeliveryMethod;
  revision?: { acceptedAt: Date | null } | null;
  fulfillment?: "payment_review" | "preparing" | "delivered" | null;
}) {
  if (order.status === "cancelled") {
    return "Cancelado";
  }
  if (order.fulfillment === "delivered" && order.status === "dispatched") {
    return "Entregado";
  }
  if (order.status === "dispatched") {
    return "Enviado";
  }
  if (order.status === "pending") {
    return order.revision?.acceptedAt
      ? "Importe aceptado · pedido pendiente de confirmación"
      : order.revision
        ? "Importe pendiente de aceptación"
        : "Pedido recibido · importe pendiente de confirmar";
  }
  if (order.paidCents === order.totalCents) {
    return order.fulfillment === "preparing" ? "En preparación" : "Pago confirmado";
  }
  return order.fulfillment === "payment_review" ? "Pago en revisión" : "Pendiente de pago";
}
