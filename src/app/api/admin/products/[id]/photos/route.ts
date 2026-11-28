export const maxDuration = 60;
import {
  getAdministrationRuntime,
  administrationEnabled,
  administrationAccess,
} from "../../../../../../lib/administration-runtime";
import { safeJson } from "../../../../../../services/auth/http";
import { handleProductPhotos } from "../../../../../../services/administration/photo-http";
import { ProductPhotos } from "../../../../../../services/administration/product-photos";
import { PhotoError } from "../../../../../../services/administration/photo-content";
import { ProductPhotoRepository } from "../../../../../../repositories/product-photos";
import { loadProductStorage } from "../../../../../../lib/product-storage";

async function handle(request: Request, context: { params: Promise<{ id: string }> }) {
  if (!administrationEnabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getAdministrationRuntime();
    return handleProductPhotos(request, (await context.params).id, {
      origin: runtime.origin,
      access: administrationAccess(runtime, request.headers),
      service: async () => {
        if (!runtime.photosEnabled) {
          throw new PhotoError("unavailable");
        }
        return new ProductPhotos(
          new ProductPhotoRepository(runtime.pool, runtime.creationEnabled),
          await loadProductStorage(process.cwd()),
        );
      },
    });
  } catch {
    return safeJson({ error: "Administración de desarrollo no disponible" }, 503);
  }
}
export const GET = handle;
export const POST = handle;
export const PATCH = handle;
export const DELETE = handle;
