import {
  administrationEnabled,
  getAdministrationRuntime,
  administrationAccess,
} from "../../../../lib/administration-runtime";
import { CatalogApprovalRepository } from "../../../../repositories/catalog-approval";
import { approvalFiltersSchema } from "../../../../schemas/catalog-approval";
import {
  handleCatalogApproval,
  approvalErrorResponse,
} from "../../../../services/administration/catalog-review-http";
import { safeJson } from "../../../../services/auth/http";
export const maxDuration = 60;
function importedCatalogEnabled() {
  return (
    administrationEnabled() && process.env.ZUMA_ENVIRONMENT !== "production" && !process.env.VERCEL
  );
}
export async function GET(request: Request) {
  if (!importedCatalogEnabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getAdministrationRuntime(),
      repository = new CatalogApprovalRepository(runtime.pool);
    return safeJson(
      await repository.list(
        administrationAccess(runtime, request.headers),
        approvalFiltersSchema.parse(Object.fromEntries(new URL(request.url).searchParams)),
      ),
    );
  } catch (error) {
    return approvalErrorResponse(error);
  }
}
export async function POST(request: Request) {
  if (!importedCatalogEnabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getAdministrationRuntime(),
      repository = new CatalogApprovalRepository(runtime.pool);
    return handleCatalogApproval(request, {
      enabled: true,
      origin: runtime.origin,
      access: administrationAccess(runtime, request.headers),
      preview: repository.preview.bind(repository),
      approve: repository.approve.bind(repository),
    });
  } catch (error) {
    return approvalErrorResponse(error);
  }
}
