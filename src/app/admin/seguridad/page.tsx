import { notFound } from "next/navigation";
import { adminPageContext } from "../../../lib/admin-page";
import { AdminNavigation } from "../../../components/admin/navigation";
const labels: Record<string, string> = {
  login_success: "Acceso autorizado",
  login_failure: "Intento de acceso rechazado",
  logout: "Cierre de sesión",
  revocation: "Revocación de sesiones",
  password_changed: "Contraseña modificada",
};
export default async function SecurityPage() {
  const { runtime } = await adminPageContext();
  if (!runtime.securityEvents) {
    notFound();
  }
  const events = await runtime.securityEvents.list();
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>Actividad de seguridad</h1>
        <p>
          Últimos 100 eventos. No se registran contraseñas, tokens, direcciones IP ni correos
          completos.
        </p>
        <div className="admin-table-wrap">
          <table className="admin-table">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Evento</th>
              </tr>
            </thead>
            <tbody>
              {events.map((e) => (
                <tr key={e.id}>
                  <td>{new Date(e.createdAt).toLocaleString("es-BO")}</td>
                  <td>{labels[e.kind] ?? "Evento"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!events.length && <p>Todavía no hay eventos registrados.</p>}
      </div>
    </>
  );
}
