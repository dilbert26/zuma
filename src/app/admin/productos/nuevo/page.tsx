import Link from "next/link";
import { adminPageContext } from "../../../../lib/admin-page";
import { AdminNavigation } from "../../../../components/admin/navigation";
import { ProductForm } from "../../../../components/admin/product-form";
import { notFound, redirect } from "next/navigation";
import {
  ProductCreationRepository,
  creationStatus,
} from "../../../../repositories/product-creation";
import { catalogIdSchema } from "../../../../schemas/catalog";
import type { CreationRequest } from "../../../../schemas/product-creation";
import { productPhotoUploadLimit } from "../../../../config/photo-limits";
export default async function NewProductPage({
  searchParams,
}: {
  searchParams: Promise<{ operation?: string }>;
}) {
  const { runtime, principal } = await adminPageContext();
  const operation = (await searchParams).operation;
  let resume: CreationRequest | undefined;
  if (operation) {
    const id = catalogIdSchema.safeParse(operation);
    if (!runtime.creationEnabled || !id.success) {
      notFound();
    }
    const data = await new ProductCreationRepository(runtime.pool).run(
      id.data,
      principal,
      async (ctx) => {
        const op = await ctx.get();
        return {
          status: creationStatus(op),
          request: op.state === "pending" ? await ctx.request(op) : null,
        };
      },
    );
    if (data.status.state === "completed") {
      redirect(`/admin/productos/${data.status.productId}?guardado=1`);
    }
    resume = data.request ?? undefined;
  }
  const [brands, categories] = await Promise.all([
    runtime.catalog.brands.list(),
    runtime.catalog.categories.list(),
  ]);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <Link href="/admin">← Productos</Link>
        <h1>
          Una nueva <em>esencia.</em>
        </h1>
        {!categories.length ? (
          <aside className="admin-notice">
            Primero crea una <Link href="/admin/clasificaciones">categoría</Link>.
          </aside>
        ) : (
          <ProductForm
            maximumPhotoBytes={productPhotoUploadLimit()}
            brands={brands}
            categories={categories}
            creationEnabled={runtime.creationEnabled}
            resume={resume}
          />
        )}
      </div>
    </>
  );
}
