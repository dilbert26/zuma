import "server-only";
import { ZodError } from "zod";
import { CatalogApprovalError } from "../../repositories/catalog-approval.ts";
import { AdministrationAccessError } from "../auth/authorization.ts";
import { AdminHttpError, assertSameOrigin, readAdminJson, safeJson } from "../auth/http.ts";
import type { AdministrationAccess } from "../../types/administration.ts";

export const approvalMessages = {
  unavailable:
    "La conversión requiere activar y verificar la migración 0009 en desarrollo. La consulta y la preparación siguen disponibles",
  changed: "El artículo cambió. Vuelve a cargar su ficha y revisa los datos antes de aprobar",
  issues: "La ficha tiene incidencias documentales pendientes. No se convirtió",
  already_approved: "El artículo ya tiene una aprobación distinta. Consulta el producto operativo",
  photo: "Falta una fotografía principal adecuada y aprobada",
  taxonomy: "Confirma la activación de su marca y categoría antes de publicar",
  identity: "No se pudo comprobar la identidad documental del artículo",
  busy: "Hay otra aprobación en curso. Espera, consulta el estado y reintenta con la misma operación",
};
export function approvalErrorResponse(error: unknown) {
  if (error instanceof CatalogApprovalError) {
    return safeJson(
      { error: approvalMessages[error.reason] },
      error.reason === "unavailable" ? 503 : 409,
    );
  }
  if (error instanceof ZodError) {
    return safeJson(
      {
        error:
          "Completa precios, costo, disponibilidad, stock y las confirmaciones de cada fila seleccionada",
      },
      400,
    );
  }
  if (error instanceof AdminHttpError) {
    return safeJson({ error: "Solicitud no permitida" }, error.status);
  }
  if (error instanceof AdministrationAccessError) {
    return safeJson({ error: "Inicia sesión nuevamente como administrador para aprobar" }, 401);
  }
  return safeJson(
    { error: "No se confirmó la operación. Consulta el estado antes de reintentar" },
    503,
  );
}
export async function handleCatalogApproval(
  request: Request,
  dependencies: {
    enabled: boolean;
    origin: string;
    access: AdministrationAccess;
    preview(access: AdministrationAccess, value: unknown): Promise<unknown>;
    approve(access: AdministrationAccess, value: unknown): Promise<unknown>;
  },
) {
  if (!dependencies.enabled) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    assertSameOrigin(request, dependencies.origin);
    const value = await readAdminJson(request, 256000);
    const action = new URL(request.url).searchParams.get("action");
    if (action !== "preview" && action !== "approve") {
      throw new AdminHttpError();
    }
    return safeJson(await dependencies[action](dependencies.access, value));
  } catch (error) {
    return approvalErrorResponse(error);
  }
}
