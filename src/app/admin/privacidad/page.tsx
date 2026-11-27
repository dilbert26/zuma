import Link from "next/link";
import { notFound } from "next/navigation";
import { AdminNavigation } from "../../../components/admin/navigation";
import { PrivacyResolution } from "../../../components/admin/commercial-controls";
import { adminCommerceContext } from "../../../lib/admin-commerce";
const kinds: Record<string, string> = {
  access: "Acceso a datos",
  correction: "Corrección",
  deletion: "Supresión",
  withdrawal: "Revocación promocional",
};
export default async function PrivacyPage({
  searchParams,
}: {
  searchParams: Promise<{ pagina?: string }>;
}) {
  const { runtime, commerce } = await adminCommerceContext();
  if (!runtime.controlsEnabled) {
    notFound();
  }
  const input = await searchParams,
    page = /^[1-9][0-9]{0,3}$/.test(input.pagina ?? "") ? Number(input.pagina) : 1;
  const requests = await commerce.privacyRequests(page);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>Solicitudes de privacidad</h1>
        <p>
          Verifica la identidad por el canal acordado antes de entregar datos o efectuar
          correcciones. Registrar la atención conserva el historial; no borra pedidos, pagos ni
          información automáticamente. Una revocación promocional ya se aplica al registrarse.
        </p>
        {requests.map((r) => (
          <section className="admin-card" key={r.id}>
            <h2>
              {kinds[r.kind] ?? "Solicitud"} ·{" "}
              <Link href={`/admin/pedidos/${r.orderId}`}>{r.number}</Link>
            </h2>
            <p>{new Date(r.createdAt).toLocaleString("es-BO")}</p>
            <p className="shop-policy-content">{r.request}</p>
            {r.resolvedAt ? <p>Atendida: {r.resolution}</p> : <PrivacyResolution id={r.id} />}
          </section>
        ))}
        {!requests.length && <p>No hay solicitudes registradas.</p>}
        <div className="admin-pagination">
          {page > 1 && <Link href={`?pagina=${page - 1}`}>← Anterior</Link>}
          {requests.length === 100 && <Link href={`?pagina=${page + 1}`}>Siguiente →</Link>}
        </div>
      </div>
    </>
  );
}
