import { ZodError } from "zod";
import {
  getAdministrationRuntime,
  administrationAccess,
  administrationEnabled,
} from "../../../../lib/administration-runtime";
import {
  assertSameOrigin,
  readAdminJson,
  safeJson,
  AdminHttpError,
} from "../../../../services/auth/http";
import {
  saveAdministrativeProduct,
  saveAdministrativeTaxonomy,
} from "../../../../services/administration/catalog";
import { AdministrationAccessError } from "../../../../services/auth/authorization";
import { RepositoryError } from "../../../../repositories/database";
export const maxDuration = 60;

export async function POST(request: Request) {
  if (!administrationEnabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getAdministrationRuntime();
    assertSameOrigin(request, runtime.origin);
    const value = await readAdminJson(request, 512000);
    const access = administrationAccess(runtime, request.headers);
    const result =
      new URL(request.url).searchParams.get("kind") === "taxonomy"
        ? await saveAdministrativeTaxonomy(runtime.pool, access, value)
        : await saveAdministrativeProduct(
            runtime.pool,
            access,
            value,
            runtime.photosEnabled,
            runtime.creationEnabled,
          );
    return safeJson({ success: true, ...result });
  } catch (error) {
    if (error instanceof ZodError) {
      return safeJson({ error: "Revisa los campos, las variantes y la fotografía" }, 400);
    }
    if (error instanceof AdminHttpError) {
      return safeJson({ error: "Solicitud no permitida" }, error.status);
    }
    if (error instanceof AdministrationAccessError) {
      return safeJson(
        {
          error:
            error.code === "reauthentication_required"
              ? "Vuelve a iniciar sesión para guardar precios o publicar"
              : "Inicia sesión como administrador",
          reauthenticate: true,
        },
        error.code === "authentication_unavailable" ? 503 : 401,
      );
    }
    if (error instanceof RepositoryError) {
      return safeJson(
        {
          error:
            error.code === "creation_pending"
              ? "Continúa la creación pendiente desde el formulario nuevo"
              : error.code === "conflict"
                ? "El código o enlace ya existe"
                : error.code === "publication_invalid"
                  ? "No se puede guardar o publicar: los importados requieren revisión comercial en Revisar importados; comprueba también fotografía, variantes, marca y categoría activas"
                  : "No se pudo guardar. Revisa las referencias y vuelve a cargar antes de reintentar",
        },
        409,
      );
    }
    return safeJson({ error: "Servicio no disponible. No se confirmó la operación" }, 503);
  }
}
