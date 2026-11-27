import Link from "next/link";
import { AdminNavigation } from "../../../components/admin/navigation";
import { adminCommerceContext } from "../../../lib/admin-commerce";
export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ pagina?: string }>;
}) {
  const { commerce } = await adminCommerceContext(),
    input = await searchParams,
    page = /^[1-9][0-9]{0,3}$/.test(input.pagina ?? "") ? Number(input.pagina) : 1;
  const contacts = await commerce.customerContacts(page);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>Contactos de solicitudes</h1>
        <p>
          Datos suministrados como invitada. Agrupar por teléfono no verifica la identidad ni crea
          una cuenta de cliente. Utilízalos únicamente para atender las solicitudes y respetar los
          consentimientos.
        </p>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Nombre informado</th>
                <th>WhatsApp</th>
                <th>Correo</th>
                <th>Ciudad</th>
                <th>Solicitudes</th>
                <th>Promociones</th>
                <th>Última solicitud</th>
              </tr>
            </thead>
            <tbody>
              {contacts.map((c) => (
                <tr key={c.phone}>
                  <td>{c.name}</td>
                  <td>{c.phone}</td>
                  <td>{c.email || "—"}</td>
                  <td>{c.city || "—"}</td>
                  <td>{c.count}</td>
                  <td>
                    {c.promotionalConsent
                      ? "Consentimiento registrado"
                      : "Sin consentimiento / retirado"}
                  </td>
                  <td>
                    <Link href={`/admin/pedidos/${c.id}`}>
                      {new Date(c.createdAt).toLocaleDateString("es-BO")} →
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!contacts.length && <p>No hay contactos registrados.</p>}
        </div>
        <div className="admin-pagination">
          {page > 1 && <Link href={`?pagina=${page - 1}`}>← Anterior</Link>}
          {contacts.length === 100 && <Link href={`?pagina=${page + 1}`}>Siguiente →</Link>}
        </div>
      </div>
    </>
  );
}
