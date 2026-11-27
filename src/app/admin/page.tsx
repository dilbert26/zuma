import Link from "next/link";
import { adminPageContext } from "../../lib/admin-page";
import { AdminNavigation } from "../../components/admin/navigation";
import { LogoutButton } from "../../components/admin/auth-form";
const labels = { draft: "Borrador", published: "Publicado", disabled: "Desactivado" };
export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; pagina?: string }>;
}) {
  const { runtime } = await adminPageContext();
  const parameters = await searchParams;
  const q = typeof parameters.q === "string" ? parameters.q.slice(0, 100) : "";
  const page =
    typeof parameters.pagina === "string" && /^[1-9][0-9]{0,4}$/.test(parameters.pagina)
      ? Number(parameters.pagina)
      : 1;
  const [result, summary] = await Promise.all([
    runtime.catalog.listAdminProducts(q, (page - 1) * 20),
    runtime.catalog.administrativeSummary(),
  ]);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <div className="admin-title">
          <div>
            <span className="admin-eyebrow">TU CATÁLOGO</span>
            <h1>
              Pequeños detalles.
              <br />
              <em>Grandes posibilidades.</em>
            </h1>
          </div>
          <Link className="admin-button" href="/admin/productos/nuevo">
            + Nuevo producto
          </Link>
        </div>
        <div className="admin-stats" aria-label="Resumen del catálogo">
          <div>
            <strong>{summary.total}</strong>
            <span>Productos</span>
          </div>
          <div>
            <strong>{summary.published}</strong>
            <span>Publicados</span>
          </div>
          <div>
            <strong>{summary.draft}</strong>
            <span>Borradores</span>
          </div>
        </div>
        <div className="admin-notice">
          {runtime.commerceEnabled
            ? "Revisa solicitudes, inventario y configuración antes de habilitar compras. Los pagos manuales requieren confirmación."
            : "Desarrollo · El módulo comercial está pendiente de la migración revisada. El catálogo continúa disponible."}
        </div>
        <form className="admin-search">
          <label htmlFor="q">Buscar por nombre, marca o código</label>
          <div>
            <input
              id="q"
              name="q"
              defaultValue={q}
              maxLength={100}
              placeholder="Encuentra un producto…"
            />
            <button className="admin-button">Buscar</button>
          </div>
        </form>
        <p className="admin-muted">
          {result.items.length} productos en esta página · Página {page}
        </p>
        <div className="admin-list">
          {result.items.map((product) => (
            <Link
              href={`/admin/productos/${product.id}`}
              key={product.id}
              className="admin-product-row"
            >
              <div>
                <strong>{product.name}</strong>
                <small>
                  {product.variantCount} presentaciones · /{product.slug}
                </small>
              </div>
              <span className={`admin-badge ${product.status}`}>{labels[product.status]}</span>
              <span aria-hidden>Editar →</span>
            </Link>
          ))}
          {!result.items.length && (
            <div className="admin-empty">
              <h2>Comienza tu colección</h2>
              <p>
                Crea una categoría y después tu primer producto. Nada aparece en el catálogo hasta
                publicarlo.
              </p>
              <Link href="/admin/clasificaciones">Gestionar categorías →</Link>
            </div>
          )}
        </div>
        <div className="admin-pagination">
          {page > 1 && (
            <Link href={`?q=${encodeURIComponent(q)}&pagina=${page - 1}`}>← Anterior</Link>
          )}
          {result.hasMore && (
            <Link href={`?q=${encodeURIComponent(q)}&pagina=${page + 1}`}>Siguiente →</Link>
          )}
        </div>
        <LogoutButton all />
      </div>
    </>
  );
}
