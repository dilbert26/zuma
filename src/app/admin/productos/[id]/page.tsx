import Link from "next/link";
import { notFound } from "next/navigation";
import { adminPageContext } from "../../../../lib/admin-page";
import { AdminNavigation } from "../../../../components/admin/navigation";
import { ProductForm } from "../../../../components/admin/product-form";
import { catalogIdSchema } from "../../../../schemas/catalog";
import { administrativeProductForm } from "../../../../services/administration/catalog";
import { ProductCreationRepository } from "../../../../repositories/product-creation";
import { productPhotoUploadLimit } from "../../../../config/photo-limits";
export default async function EditProductPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ guardado?: string }>;
}) {
  const { runtime, principal } = await adminPageContext();
  const id = catalogIdSchema.safeParse((await params).id);
  if (!id.success) {
    notFound();
  }
  const [product, brands, categories] = await Promise.all([
    runtime.catalog.getAdminProduct(id.data),
    runtime.catalog.brands.list(),
    runtime.catalog.categories.list(),
  ]);
  if (!product) {
    notFound();
  }
  if (runtime.creationEnabled) {
    const operation = await new ProductCreationRepository(runtime.pool).pendingForProduct(
      product.id,
      principal.administratorId,
    );
    if (operation) {
      return (
        <>
          <AdminNavigation />
          <div className="admin-content">
            <h1>Creación pendiente</h1>
            <p>
              El producto sigue como borrador. Sus datos y fotografías están vinculados a una
              operación recuperable.
            </p>
            <Link href={`/admin/productos/nuevo?operation=${operation}`}>
              Continuar la misma creación
            </Link>
          </div>
        </>
      );
    }
  }
  const form = administrativeProductForm(product);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <Link href="/admin">← Productos</Link>
        <h1>
          Edita tu <em>colección.</em>
        </h1>
        {(await searchParams).guardado === "1" && (
          <p className="admin-notice" role="status">
            Producto y variantes guardados.{" "}
            {product.status === "published" ? (
              <Link
                href={
                  process.env.ZUMA_SHOP_ENABLED === "true"
                    ? `/producto/${product.slug}`
                    : `/desarrollo/producto/${product.slug}`
                }
                target="_blank"
              >
                Ver publicación ↗
              </Link>
            ) : (
              "Todavía no aparece en el catálogo público."
            )}
          </p>
        )}
        <ProductForm
          maximumPhotoBytes={productPhotoUploadLimit()}
          key={JSON.stringify(form)}
          product={form}
          brands={brands}
          categories={categories}
          photosEnabled={runtime.photosEnabled}
        />
      </div>
    </>
  );
}
