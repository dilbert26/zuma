import {
  getDevelopmentAdmin,
  developmentAdminEnabled,
  administrationAccess,
} from "../../../../lib/development-admin";
import { safeJson } from "../../../../services/auth/http";
import { handleProductCreation } from "../../../../services/administration/creation-http";
import { ProductCreation } from "../../../../services/administration/product-creation";
import { ProductCreationRepository } from "../../../../repositories/product-creation";
import { loadProductStorage } from "../../../../lib/product-storage";

async function handle(request: Request) {
  if (!developmentAdminEnabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getDevelopmentAdmin();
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
