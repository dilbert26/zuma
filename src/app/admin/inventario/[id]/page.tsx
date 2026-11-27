import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AdminNavigation } from "../../../../components/admin/navigation";
import { adminCommerceContext } from "../../../../lib/admin-commerce";
import { inventoryMovementLabels } from "../../../../config/commerce-labels";
export default async function MovementsPage({ params }: { params: Promise<{ id: string }> }) {
  const { commerce } = await adminCommerceContext();
  const parsed = z.uuid().safeParse((await params).id);
  if (!parsed.success) {
    notFound();
  }
  const rows = await commerce.movements(parsed.data);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <Link href="/admin/inventario">← Inventario</Link>
        <h1>Historial de movimientos</h1>
        <p>
          Últimos 100 movimientos. Los registros conservan el motivo y la identidad responsable.
        </p>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Operación</th>
                <th>Física anterior → nueva</th>
                <th>Reserva anterior → nueva</th>
                <th>Motivo</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td>{new Date(r.createdAt).toLocaleString("es-BO")}</td>
                  <td>{inventoryMovementLabels[r.kind] ?? "Movimiento"}</td>
                  <td>
                    {r.previousPhysical} → {r.physical}
                  </td>
                  <td>
                    {r.previousReserved} → {r.reserved}
                  </td>
                  <td>{r.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {!rows.length && <p>No hay movimientos registrados.</p>}
        </div>
      </div>
    </>
  );
}
