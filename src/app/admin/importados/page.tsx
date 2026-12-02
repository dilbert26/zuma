import { notFound } from "next/navigation";
import { adminPageContext } from "../../../lib/admin-page";
import { administrationEnabled } from "../../../lib/administration-runtime";
import { headers } from "next/headers";
import { administrationAccess } from "../../../lib/administration-runtime";
import { CatalogApprovalRepository } from "../../../repositories/catalog-approval";
import { approvalFiltersSchema } from "../../../schemas/catalog-approval";
import { AdminNavigation } from "../../../components/admin/navigation";
import { ImportedCatalogReview } from "../../../components/admin/imported-catalog-review";
import { CatalogUpdatePreparation } from "../../../components/admin/catalog-update-preparation";

export default async function ImportedCatalogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (
    !administrationEnabled() ||
    process.env.ZUMA_ENVIRONMENT === "production" ||
    process.env.VERCEL
  ) {
    notFound();
  }
  const { runtime } = await adminPageContext();
  const raw = await searchParams;
  const parsed = approvalFiltersSchema.safeParse(
    Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string")),
  );
  const filters = parsed.success ? parsed.data : approvalFiltersSchema.parse({});
  const data = await new CatalogApprovalRepository(runtime.pool).list(
    administrationAccess(runtime, new Headers(await headers())),
    filters,
  );
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <span className="admin-eyebrow">REVISIÓN COMERCIAL · DESARROLLO</span>
        <h1>
          De la revista
          <br />
          <em>a tu catálogo.</em>
        </h1>
        <CatalogUpdatePreparation brand={filters.brand} category={filters.category} q={filters.q} />
        <ImportedCatalogReview data={data} filters={filters} />
      </div>
    </>
  );
}
