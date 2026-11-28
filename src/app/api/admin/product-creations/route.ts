import {
  getAdministrationRuntime,
  administrationEnabled,
  administrationAccess,
} from "../../../../lib/administration-runtime";
import { safeJson } from "../../../../services/auth/http";
import { handleProductCreation } from "../../../../services/administration/creation-http";
import { ProductCreation } from "../../../../services/administration/product-creation";
import { ProductCreationRepository } from "../../../../repositories/product-creation";
import { loadProductStorage } from "../../../../lib/product-storage";
export const maxDuration = 60;

async function handle(request: Request) {
  if (!administrationEnabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getAdministrationRuntime();
    return handleProductCreation(request, {
      enabled: runtime.creationEnabled,
      origin: runtime.origin,
      access: administrationAccess(runtime, request.headers),
      service: () =>
        new ProductCreation(new ProductCreationRepository(runtime.pool), () =>
          loadProductStorage(process.cwd()),
        ),
    });
  } catch {
    return safeJson({ error: "Administración de desarrollo no disponible" }, 503);
  }
}
export const GET = handle;
export const POST = handle;
