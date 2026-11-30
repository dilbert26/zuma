import { provisionalCatalogEnabled } from "./provisional-catalog.ts";

export const DEMO_LABEL = "DATOS DE PRUEBA · SIN VENTA, PAGO NI RESERVA REAL";
export const DEMO_PAYMENT_ID = "dcf04e9a-c8d0-4e8c-a839-095c46af9001";
export const DEMO_DELIVERY_ID = "dcf04e9a-c8d0-4e8c-a839-095c46af9002";
export const DEMO_CUSTOMER = {
  name: "Cliente sintético Zuma",
  phone: "59170000000",
  email: "",
  address: "",
  city: "",
  notes: "DATOS DE PRUEBA. No contactar ni entregar mercadería.",
};
export const DEMO_PAYMENT = {
  id: DEMO_PAYMENT_ID,
  name: "DATOS DE PRUEBA · Sin pago",
  kind: "cash" as const,
  instructions: "Simulación sin cobro. No pagar, transferir ni enviar comprobantes.",
  qrUrl: null,
  isActive: true,
};
export const DEMO_DELIVERY = {
  id: DEMO_DELIVERY_ID,
  name: "DATOS DE PRUEBA · Sin entrega",
  kind: "pickup" as const,
  instructions: "Simulación sin envío ni recojo de mercadería.",
  feeCents: "0",
  isActive: true,
};
export function demoCheckoutEnabled(environment = process.env) {
  if (![undefined, "", "false", "true"].includes(environment.ZUMA_DEMO_CHECKOUT)) {
    throw new Error("demo_environment_invalid");
  }
  if (environment.ZUMA_DEMO_CHECKOUT !== "true") {
    return false;
  }
  let local = false;
  try {
    const origin = new URL(environment.ZUMA_DEV_AUTH_ORIGIN ?? "");
    local =
      origin.origin === environment.ZUMA_DEV_AUTH_ORIGIN &&
      origin.protocol === "http:" &&
      ["127.0.0.1", "localhost"].includes(origin.hostname) &&
      Number(origin.port) >= 1024;
  } catch {
    /* Configuración inválida: bloquear, sin recurrir a ventas normales. */
  }
  if (!provisionalCatalogEnabled(environment) || !local) {
    throw new Error("demo_environment_invalid");
  }
  return true;
}
export const isDemoOrder = (number: string) => number.startsWith("DEMO-");
export const demoPolicies = () =>
  ["privacidad", "condiciones", "entregas", "cancelaciones", "devoluciones"].map((slug, index) => ({
    id: `dcf04e9a-c8d0-4e8c-a839-095c46af901${index}`,
    versionId: `dcf04e9a-c8d0-4e8c-a839-095c46af902${index}`,
    slug,
    title: `DATOS DE PRUEBA · ${slug}`,
    publishedTitle: `DATOS DE PRUEBA · ${slug}`,
    draft: "",
    version: 1,
    publishedAt: "2026-11-30T00:00:00.000Z",
    content:
      "AVISO DE DEMOSTRACIÓN, SIN EFECTOS COMERCIALES. Solo se utilizan datos sintéticos. No se compra, paga, reserva ni entrega mercadería. No se envían mensajes ni correos. Este aviso no sustituye las políticas comerciales definitivas de Zuma.",
  }));
