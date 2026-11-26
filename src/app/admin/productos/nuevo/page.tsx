import Link from "next/link";
import { adminPageContext } from "../../../../lib/admin-page";
import { AdminNavigation } from "../../../../components/admin/navigation";
import { ProductForm } from "../../../../components/admin/product-form";
export default async function NewProductPage() {
  const { runtime } = await adminPageContext();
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
          <ProductForm brands={brands} categories={categories} />
        )}
      </div>
    </>
  );
}
