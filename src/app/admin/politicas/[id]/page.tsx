import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AdminNavigation } from "../../../../components/admin/navigation";
import { adminCommerceContext } from "../../../../lib/admin-commerce";
export default async function PolicyHistoryPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ pagina?: string }>;
}) {
  const { commerce } = await adminCommerceContext(),
    id = z.uuid().safeParse((await params).id);
  if (!id.success) {
    notFound();
  }
  const input = await searchParams,
    page = /^[1-9][0-9]{0,3}$/.test(input.pagina ?? "") ? Number(input.pagina) : 1;
  const versions = await commerce.policyHistory(id.data, page);
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <Link href="/admin/politicas">← Políticas</Link>
        <h1>Versiones publicadas</h1>
        <p>
          Los textos históricos son inmutables. Los pedidos conservan la referencia de la versión
          aceptada.
        </p>
        {versions.map((v) => (
          <details className="admin-card" key={v.version}>
            <summary>
              {v.title} · Versión {v.version} · {new Date(v.publishedAt).toLocaleString("es-BO")}
            </summary>
            <div className="shop-policy-content">{v.content}</div>
          </details>
        ))}
        {!versions.length && <p>No hay versiones en esta página.</p>}
        <div className="admin-pagination">
          {page > 1 && <Link href={`?pagina=${page - 1}`}>← Anterior</Link>}
          {versions.length === 10 && <Link href={`?pagina=${page + 1}`}>Siguiente →</Link>}
        </div>
      </div>
    </>
  );
}
