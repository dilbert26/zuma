import { adminPageContext } from "../../../lib/admin-page";
import { AdminNavigation } from "../../../components/admin/navigation";
import { TaxonomyForm } from "../../../components/admin/taxonomy-form";
export default async function TaxonomyPage() {
  const { runtime } = await adminPageContext();
  const [brands, categories] = await Promise.all([
    runtime.catalog.brands.list(),
    runtime.catalog.categories.list(),
  ]);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>
          Ordena tu <em>universo.</em>
        </h1>
        <p className="admin-notice">
          Desactivar una marca o categoría oculta sus productos del catálogo público. No elimina
          datos ni historial. Se muestran hasta cien por clasificación.
        </p>
        <div className="admin-grid">
          {(
            [
              { kind: "brands", title: "Marcas", items: brands },
              { kind: "categories", title: "Categorías", items: categories },
            ] as const
          ).map(({ kind, title, items }) => (
            <section className="admin-card" key={kind}>
              <h2>{title}</h2>
              <details>
                <summary>+ Crear {kind === "brands" ? "marca" : "categoría"}</summary>
                <TaxonomyForm kind={kind} />
              </details>
              {items.map((item) => (
                <details key={item.id} className="admin-variant">
                  <summary>
                    {item.name} · {item.isActive ? "Activa" : "Inactiva"}
                  </summary>
                  <TaxonomyForm kind={kind} item={item} />
                </details>
              ))}
            </section>
          ))}
        </div>
      </div>
    </>
  );
}
