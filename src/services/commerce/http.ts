import "server-only";
import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { ZodError } from "zod";
import { CommerceError } from "../../repositories/commerce.ts";
import { RepositoryError } from "../../repositories/database.ts";
import { AdministrationAccessError } from "../auth/authorization.ts";
import { AdminHttpError, safeJson } from "../auth/http.ts";

export function commerceResponse(error: unknown) {
  if (error instanceof ZodError) {
    return safeJson({ error: "Revisa los datos del formulario" }, 400);
  }
  if (error instanceof AdminHttpError) {
    return safeJson({ error: "Solicitud no permitida" }, error.status);
  }
  if (error instanceof AdministrationAccessError) {
    return safeJson(
      {
        error:
          error.code === "authentication_unavailable"
            ? "El servicio de acceso no está disponible temporalmente"
            : "Inicia sesión nuevamente como administrador",
      },
      error.code === "authentication_unavailable" ? 503 : 401,
    );
  }
  if (error instanceof CommerceError) {
    const messages = {
      unavailable:
        "La tienda no está disponible para registrar solicitudes. Revisa la configuración",
      stock: "La disponibilidad cambió. Revisa las cantidades antes de continuar",
      changed: "Los importes o condiciones cambiaron. Actualiza el resumen y confirma de nuevo",
      conflict: "Esta operación pertenece a otros datos. No se duplicó la solicitud",
      state: "El estado o importe no permite esta operación",
      limit: "Se alcanzó un límite. Espera o revisa la cantidad",
      missing: "No se encontró la solicitud o falta configuración obligatoria",
    };
    return safeJson(
      { error: messages[error.reason] },
      error.reason === "missing"
        ? 404
        : error.reason === "limit"
          ? 429
          : error.reason === "unavailable"
            ? 503
            : 409,
    );
  }
  if (error instanceof RepositoryError) {
    return safeJson(
      {
        error:
          "No se confirmó la operación. Conserva la referencia y comprueba su estado antes de reintentar",
      },
      503,
    );
  }
  return safeJson({ error: "No se pudo completar la operación" }, 503);
}
export function rateSubject(request: Request, signingKey: string) {
  if (signingKey.length < 32) {
    throw new CommerceError("unavailable");
  }
  let address = "127.0.0.1";
  if (process.env.NODE_ENV === "production") {
    if (process.env.VERCEL !== "1") {
      throw new CommerceError("unavailable");
    }
    address = request.headers.get("x-vercel-forwarded-for") ?? "";
    if (!isIP(address)) {
      throw new CommerceError("unavailable");
    }
  }
  return createHmac("sha256", signingKey)
    .update("checkout-ip:" + address)
    .digest("hex");
}
