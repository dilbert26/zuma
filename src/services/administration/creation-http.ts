import "server-only";
import { ZodError } from "zod";
import {
  requireAdministrator,
  requireFreshAdministrator,
  AdministrationAccessError,
} from "../auth/authorization.ts";
import { assertSameOrigin, safeJson, AdminHttpError } from "../auth/http.ts";
import { photoBody, PhotoError } from "./photo-content.ts";
import { productPhotoUploadLimit } from "../../config/photo-limits.ts";
import { CreationError } from "./creation-error.ts";
import { catalogIdSchema } from "../../schemas/catalog.ts";
import { PHOTO_MIME_TYPES } from "../../schemas/product-photos.ts";
import type { AdministrationAccess } from "../../types/administration.ts";
import type { ProductCreation } from "./product-creation.ts";

export async function handleProductCreation(
  request: Request,
  dependencies: {
    enabled: boolean;
    origin: string;
    access: AdministrationAccess;
    service(): ProductCreation;
  },
) {
  try {
    if (!dependencies.enabled) {
      return safeJson({ error: "Guardado único pendiente de activar con contrato 4" }, 503);
    }
    const url = new URL(request.url),
      action = url.searchParams.get("action") ?? "start";
    if (request.method !== "GET") {
      assertSameOrigin(
        request,
        dependencies.origin,
        action === "upload" ? PHOTO_MIME_TYPES : ["application/json"],
      );
      await requireFreshAdministrator(dependencies.access);
    } else {
      await requireAdministrator(dependencies.access);
    }
    const service = dependencies.service();
    if (request.method === "GET") {
      return safeJson(
        await service.status(
          dependencies.access,
          catalogIdSchema.parse(url.searchParams.get("id")),
        ),
      );
    }
    if (request.method !== "POST") {
      return safeJson({ error: "Ruta no disponible" }, 404);
    }
    if (action === "start") {
      const bytes = await photoBody(request, 512000);
      let value: unknown;
      try {
        value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      } catch {
        throw new AdminHttpError();
      }
      return safeJson(await service.start(dependencies.access, value));
    }
    const id = catalogIdSchema.parse(url.searchParams.get("id"));
    if (action === "upload") {
      const photoId = catalogIdSchema.parse(url.searchParams.get("photo"));
      const bytes = await photoBody(request, productPhotoUploadLimit());
      return safeJson(
        await service.upload(
          dependencies.access,
          id,
          photoId,
          bytes,
          request.headers.get("content-type")!.split(";")[0].trim(),
        ),
      );
    }
    if (action === "finish") {
      return safeJson(await service.finish(dependencies.access, id));
    }
    return safeJson({ error: "Ruta no disponible" }, 404);
  } catch (error) {
    if (error instanceof AdministrationAccessError) {
      return safeJson(
        { error: "Inicia sesión nuevamente como administrador" },
        error.code === "authentication_unavailable" ? 503 : 401,
      );
    }
    if (error instanceof AdminHttpError) {
      return safeJson({ error: "Solicitud no permitida" }, error.status);
    }
    if (error instanceof ZodError) {
      return safeJson({ error: "Revisa los datos, variantes y fotografías" }, 400);
    }
    if (error instanceof PhotoError) {
      return safeJson(
        {
          error:
            "Fotografía no confirmada. Conserva la operación y vuelve a seleccionar el mismo archivo si falta",
        },
        error.code === "too_large" ? 413 : error.code === "invalid_image" ? 400 : 503,
      );
    }
    if (error instanceof CreationError) {
      const messages = {
        busy: "La transferencia está en curso o pendiente de recuperación. Espera dos minutos y continúa con la misma referencia y archivos originales",
        conflict: "La referencia pertenece a otros datos. No se modificó la operación original",
        incomplete: "Creación pendiente. Revisa las fotografías y continúa la misma operación",
        forbidden: "Operación no autorizada",
        not_found: "No se encontró esa operación",
        unavailable: "Guardado único no disponible",
      };
      return safeJson(
        { error: messages[error.code] },
        error.code === "forbidden"
          ? 403
          : error.code === "not_found"
            ? 404
            : error.code === "busy"
              ? 429
              : error.code === "conflict"
                ? 409
                : 503,
      );
    }
    return safeJson(
      { error: "No se confirmó la creación. Conserva la referencia; no inicies otro producto" },
      503,
    );
  }
}
