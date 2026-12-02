import "server-only";
import { ZodError } from "zod";
import { CatalogUpdatePlanError } from "../catalog/update-sheet.ts";
import { CatalogUpdateApplicationError } from "../../repositories/catalog-update-state.ts";
import { AdministrationAccessError } from "../auth/authorization.ts";
import { assertSameOrigin, readAdminJson, safeJson, AdminHttpError } from "../auth/http.ts";

export function catalogUpdateError(error: unknown) {
  if (error instanceof AdministrationAccessError) {
    return safeJson(
      { error: "Inicia sesión nuevamente como administrador para revisar esta propuesta" },
      error.code === "authentication_unavailable" ? 503 : 401,
    );
  }
  if (error instanceof AdminHttpError) {
    return safeJson({ error: "Solicitud no permitida" }, error.status);
  }
  if (error instanceof CatalogUpdatePlanError) {
    return safeJson({ error: error.message }, error.reason === "sheet" ? 400 : 409);
  }
  if (error instanceof CatalogUpdateApplicationError) {
    return safeJson(
      { error: error.message, reason: error.reason },
      error.reason === "migration_required" ? 503 : 409,
    );
  }
  if (error instanceof ZodError) {
    return safeJson({ error: "Revisa el formato y los campos de la propuesta" }, 400);
  }
  return safeJson(
    {
      error:
        "No se confirmó el resultado. Consulta los lotes recientes antes de reintentar; no repitas una escritura incierta",
    },
    503,
  );
}
export async function handleCatalogUpdatePlan(
  request: Request,
  dependencies: {
    enabled: boolean;
    origin: string;
    preview(value: unknown): Promise<unknown>;
    confirm(value: unknown): Promise<unknown>;
    proposal?(value: unknown): Promise<unknown>;
    apply?(value: unknown): Promise<unknown>;
    status?(value: unknown): Promise<unknown>;
    history?(value: unknown): Promise<unknown>;
  },
) {
  if (!dependencies.enabled) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    assertSameOrigin(request, dependencies.origin);
    const action = new URL(request.url).searchParams.get("action");
    if (
      action !== "preview" &&
      action !== "confirm" &&
      action !== "proposal" &&
      action !== "apply" &&
      action !== "status" &&
      action !== "history"
    ) {
      throw new AdminHttpError();
    }
    const handler = dependencies[action];
    if (!handler) {
      throw new AdminHttpError();
    }
    return safeJson(await handler(await readAdminJson(request, 2100000)));
  } catch (error) {
    return catalogUpdateError(error);
  }
}
