import {
  administrationEnabled,
  getAdministrationRuntime,
  administrationAccess,
} from "../../../../../lib/administration-runtime";
import { provisionalCatalogEnabled } from "../../../../../config/provisional-catalog";
import { CatalogUpdatePlanRepository } from "../../../../../repositories/catalog-update-plan";
import {
  catalogUpdateError,
  handleCatalogUpdatePlan,
} from "../../../../../services/administration/catalog-update-http";
import { safeJson } from "../../../../../services/auth/http";
const enabled = () => administrationEnabled() && provisionalCatalogEnabled();
export const maxDuration = 60;
export async function GET(request: Request) {
  if (!enabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getAdministrationRuntime(),
      access = administrationAccess(runtime, request.headers);
    const csv = await new CatalogUpdatePlanRepository(runtime.pool).template(
      access,
      Object.fromEntries(new URL(request.url).searchParams),
    );
    return new Response(csv, {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="zuma-propuesta-por-sku.csv"',
        "cache-control": "no-store, private",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    return catalogUpdateError(error);
  }
}
export async function POST(request: Request) {
  if (!enabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getAdministrationRuntime(),
      access = administrationAccess(runtime, request.headers),
      repository = new CatalogUpdatePlanRepository(runtime.pool);
    return handleCatalogUpdatePlan(request, {
      enabled: true,
      origin: runtime.origin,
      preview: (value) => repository.preview(access, value),
      confirm: (value) => repository.confirm(access, value),
    });
  } catch (error) {
    return catalogUpdateError(error);
  }
}
