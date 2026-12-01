import { shopResponseSchemas } from "../schemas/commerce.ts";
import type { z } from "zod";

export class ShopRequestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/** Una cancelación de navegación no sustituye el límite de espera. Un resultado
 * ilegible es incierto: nunca se convierte en un rechazo comercial definitivo. */
export async function shopPost<A extends keyof typeof shopResponseSchemas>(
  action: A,
  body: unknown,
  signal?: AbortSignal,
): Promise<z.infer<(typeof shopResponseSchemas)[A]>> {
  const timeout = AbortSignal.timeout(30000);
  try {
    const response = await fetch("/api/shop/" + action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
    const value: unknown = await response.json();
    if (!response.ok) {
      throw new ShopRequestError(
        typeof value === "object" &&
          value !== null &&
          "error" in value &&
          typeof value.error === "string" &&
          value.error.length > 0 &&
          value.error.length <= 400
          ? value.error
          : "No se pudo completar la operación. Revisa tu selección antes de continuar",
        response.status,
      );
    }
    const result = shopResponseSchemas[action].safeParse(value);
    if (!result.success) {
      throw new ShopRequestError(
        "No se pudo verificar la respuesta. Conserva tu carrito y comprueba tu última solicitud antes de reintentar",
        0,
      );
    }
    return result.data as z.infer<(typeof shopResponseSchemas)[A]>;
  } catch (error) {
    if (error instanceof ShopRequestError) {
      throw error;
    }
    throw new ShopRequestError(
      timeout.aborted
        ? "La operación tardó demasiado. Conserva tu carrito y comprueba tu última solicitud antes de reintentar"
        : "No se confirmó la respuesta. Comprueba tu conexión y tu última solicitud antes de reintentar",
      0,
    );
  }
}
