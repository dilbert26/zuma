import { AdminNavigation } from "../../../components/admin/navigation";
import { InventoryManager } from "../../../components/admin/commerce-forms";
import { adminCommerceContext } from "../../../lib/admin-commerce";
import Link from "next/link";
export default async function InventoryPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; pagina?: string }>;
}) {
  const { commerce } = await adminCommerceContext();
  const parameters = await searchParams,
    search = typeof parameters.q === "string" ? parameters.q.slice(0, 100) : "",
    page = /^[1-9][0-9]{0,3}$/.test(parameters.pagina ?? "") ? Number(parameters.pagina) : 1;
  const rows = await commerce.inventory(search, page);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>Inventario</h1>
        <p>
          Las solicitudes pendientes no reservan unidades. La confirmación administrativa reserva y
          el despacho registra la salida física.
        </p>
        <form className="admin-search">
          <label>
            Buscar producto o código
            <input name="q" defaultValue={search} maxLength={100} />
          </label>
          <button className="admin-button">Buscar</button>
        </form>
        <InventoryManager key={search + page + rows[0]?.id} rows={rows} />
        <div className="admin-pagination">
          {page > 1 && (
            <Link href={`?q=${encodeURIComponent(search)}&pagina=${page - 1}`}>← Anterior</Link>
          )}
          {rows.length === 100 && (
            <Link href={`?q=${encodeURIComponent(search)}&pagina=${page + 1}`}>Siguiente →</Link>
          )}
        </div>
      </div>
    </>
  );
}
