import "server-only";
import { ZodError } from "zod";
import { assertSameOrigin, readAdminJson, safeJson, AdminHttpError } from "../auth/http.ts";
import {
  AdministrationAccessError,
  requireAdministrator,
  requireFreshAdministrator,
} from "../auth/authorization.ts";
import { PhotoError, photoBody } from "./photo-content.ts";
import { productPhotoUploadLimit } from "../../config/photo-limits.ts";
import { PHOTO_MIME_TYPES } from "../../schemas/product-photos.ts";
import { RepositoryError } from "../../repositories/database.ts";
import type { AdministrationAccess } from "../../types/administration.ts";
import type { ProductPhotos } from "./product-photos.ts";
import { catalogIdSchema, imageReferenceSchema } from "../../schemas/catalog.ts";

export async function handleProductPhotos(
  request: Request,
  productId: string,
  dependencies: {
    origin: string;
    access: AdministrationAccess;
    service(): Promise<ProductPhotos>;
  },
) {
  try {
    const url = new URL(request.url);
    const operation = url.searchParams.get("action") ?? "upload";
    if (request.method !== "GET") {
      assertSameOrigin(
        request,
        dependencies.origin,
        request.method === "POST" && operation === "upload"
          ? PHOTO_MIME_TYPES
          : ["application/json"],
      );
    }
    if (request.method === "GET") {
      await requireAdministrator(dependencies.access);
    } else {
      await requireFreshAdministrator(dependencies.access);
    }
    catalogIdSchema.parse(productId);
    if (request.method === "GET") {
      return safeJson(await (await dependencies.service()).list(dependencies.access, productId));
    }
    if (request.method === "POST" && operation === "upload") {
      const alt = imageReferenceSchema.shape.alt.parse(url.searchParams.get("alt"));
      const service = await dependencies.service();
      const bytes = await photoBody(request, productPhotoUploadLimit());
      return safeJson(
        await service.upload(
          dependencies.access,
          productId,
          bytes,
          request.headers.get("content-type")!.split(";")[0].trim(),
          alt,
        ),
        201,
      );
    }
    if (request.method === "PATCH") {
      const body = await readAdminJson(request, 4096);
      return safeJson(
        await (await dependencies.service()).reorder(dependencies.access, productId, body),
      );
    }
    if ((request.method === "POST" && operation === "recover") || request.method === "DELETE") {
      const id = catalogIdSchema.parse(url.searchParams.get("id"));
      const service = await dependencies.service();
      return safeJson(
        request.method === "DELETE"
          ? await service.remove(dependencies.access, productId, id)
          : await service.recover(dependencies.access, productId, id),
      );
    }
    return safeJson({ error: "Ruta no disponible" }, 404);
  } catch (error) {
    if (error instanceof AdministrationAccessError) {
      return safeJson(
        {
          error:
            error.code === "reauthentication_required"
              ? "Vuelve a iniciar sesión para gestionar fotografías"
              : "Inicia sesión como administrador",
        },
        error.code === "authentication_unavailable" ? 503 : error.code === "forbidden" ? 403 : 401,
      );
    }
    if (error instanceof AdminHttpError) {
      return safeJson({ error: "Solicitud no permitida" }, error.status);
    }
    if (error instanceof ZodError) {
      return safeJson({ error: "Revisa el producto, las fotografías y sus descripciones" }, 400);
    }
    if (error instanceof PhotoError) {
      const messages = {
        unavailable: "Fotografías pendientes de activar en desarrollo",
        invalid_image: "Archivo incompleto o imagen no válida. Usa JPG, PNG o WebP sin animación",
        too_large: "Cada imagen admite como máximo 5 MB",
        busy: "Hay imágenes en proceso. Reintenta en unos segundos",
        storage_failed:
          "No se confirmó el almacenamiento. Recarga la galería antes de reintentar; puede haber una operación pendiente",
      };
      return safeJson(
        { error: messages[error.code] },
        error.code === "too_large"
          ? 413
          : error.code === "busy"
            ? 429
            : error.code === "invalid_image"
              ? 400
              : 503,
      );
    }
    if (error instanceof RepositoryError) {
      return safeJson(
        {
          error:
            error.code === "creation_pending"
              ? "Completa primero la creación pendiente del producto"
              : error.code === "publication_invalid"
                ? "Despublica el producto antes de eliminar su última fotografía"
                : "No se confirmó el cambio. Recarga la galería; admite hasta ocho fotografías, incluidas las operaciones pendientes",
        },
        error.code === "not_found" ? 404 : 409,
      );
    }
    return safeJson({ error: "No se confirmó la operación de fotografías" }, 503);
  }
}
