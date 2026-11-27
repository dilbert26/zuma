import Link from "next/link";
import { AdminNavigation } from "../../../components/admin/navigation";
import { OrdersList } from "../../../components/admin/commerce-forms";
import { adminCommerceContext } from "../../../lib/admin-commerce";
export default async function OrdersPage({
  searchParams,
}: {
  searchParams: Promise<{ pagina?: string }>;
}) {
  const { commerce } = await adminCommerceContext();
  const parameters = await searchParams;
  const page = /^[1-9][0-9]{0,3}$/.test(parameters.pagina ?? "") ? Number(parameters.pagina) : 1;
  const orders = await commerce.orders("", page);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>Solicitudes de compra</h1>
        <p>
          Una solicitud no confirma una venta ni un pago. Revisa disponibilidad, importes y acuerdos
          antes de confirmar.
        </p>
        <OrdersList orders={orders} />
        <div className="admin-pagination">
          {page > 1 && <Link href={`?pagina=${page - 1}`}>← Anterior</Link>}
          {orders.length === 100 && <Link href={`?pagina=${page + 1}`}>Siguiente →</Link>}
        </div>
      </div>
    </>
  );
}
