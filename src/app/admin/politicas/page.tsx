import { AdminNavigation } from "../../../components/admin/navigation";
import { PolicyEditor } from "../../../components/admin/commerce-forms";
import { adminCommerceContext } from "../../../lib/admin-commerce";
import Link from "next/link";
export default async function PoliciesPage() {
  const { commerce } = await adminCommerceContext();
  const policies = await commerce.policies();
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>Políticas y páginas comerciales</h1>
        <p>
          Los borradores no son públicos. Cada publicación conserva una versión inmutable y los
          pedidos referencian las versiones aceptadas. Revisa y aprueba los textos antes de
          habilitar solicitudes.
        </p>
        {policies.map((policy) => (
          <section key={policy.id + policy.version + policy.draft}>
            <PolicyEditor policy={policy} />
            <Link href={`/admin/politicas/${policy.id}`}>
              Ver historial de versiones publicadas →
            </Link>
          </section>
        ))}
        {policies.length < 5 && <PolicyEditor />}
      </div>
    </>
  );
}
