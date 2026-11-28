import {
  administrationEnabled,
  getAdministrationRuntime,
  administrationAccess,
} from "../../../../../lib/administration-runtime";
import { requireAdministrator } from "../../../../../services/auth/authorization";
import { CatalogApprovalRepository } from "../../../../../repositories/catalog-approval";
import { approvalFiltersSchema } from "../../../../../schemas/catalog-approval";
import {
  approvalSheetRows,
  encodeApprovalCsv,
  decodeApprovalCsv,
  parseApprovalSheet,
} from "../../../../../services/catalog/approval-sheet";
import {
  assertSameOrigin,
  readAdminJson,
  safeJson,
  AdminHttpError,
} from "../../../../../services/auth/http";
import { approvalErrorResponse } from "../../../../../services/administration/catalog-review-http";
const enabled = () =>
  administrationEnabled() && process.env.ZUMA_ENVIRONMENT !== "production" && !process.env.VERCEL;
export const maxDuration = 60;
export async function GET(request: Request) {
  if (!enabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getAdministrationRuntime(),
      access = administrationAccess(runtime, request.headers),
      repository = new CatalogApprovalRepository(runtime.pool);
    await requireAdministrator(access);
    const filters = approvalFiltersSchema.parse(
        Object.fromEntries(new URL(request.url).searchParams),
      ),
      rows = [];
    for (let page = 1; page <= 10; page++) {
      const result = await repository.list(access, { ...filters, page });
      rows.push(...result.items);
      if (!result.hasMore) {
        break;
      }
    }
    return new Response(encodeApprovalCsv(approvalSheetRows(rows.filter((r) => !r.approved))), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": 'attachment; filename="zuma-aprobacion-comercial.csv"',
        "cache-control": "no-store, private",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    return approvalErrorResponse(error);
  }
}
export async function POST(request: Request) {
  if (!enabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  try {
    const runtime = await getAdministrationRuntime();
    assertSameOrigin(request, runtime.origin);
    await requireAdministrator(administrationAccess(runtime, request.headers));
    const value = await readAdminJson(request, 2100000);
    if (
      !value ||
      typeof value !== "object" ||
      !("text" in value) ||
      typeof value.text !== "string"
    ) {
      throw new AdminHttpError();
    }
    try {
      return safeJson(parseApprovalSheet(decodeApprovalCsv(value.text)));
    } catch {
      return safeJson(
        {
          error:
            "La plantilla no coincide o excede los límites: utiliza el CSV descargado, hasta 250 filas y 2 MB, sin cambiar las columnas",
        },
        400,
      );
    }
  } catch (error) {
    return approvalErrorResponse(error);
  }
}
