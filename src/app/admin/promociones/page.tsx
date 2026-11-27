import { notFound } from "next/navigation";
import { AdminNavigation } from "../../../components/admin/navigation";
import { PromotionEditor } from "../../../components/admin/commercial-controls";
import { adminCommerceContext } from "../../../lib/admin-commerce";
import { PromotionRepository } from "../../../repositories/promotions";
export default async function PromotionsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { runtime, commerce } = await adminCommerceContext();
  if (!runtime.controlsEnabled) {
    notFound();
  }
  const input = await searchParams,
    q = typeof input.q === "string" ? input.q.slice(0, 100) : "";
  const [campaigns, products, variants] = await Promise.all([
    new PromotionRepository(runtime.pool).list(),
    runtime.catalog.listAdminProducts(q, 0),
    commerce.inventory(q),
  ]);
  const options = [
    ...products.items.map((p) => ({ id: p.id, name: p.name, kind: "product" as const })),
    ...variants.map((v) => ({
      id: v.id,
      name: `${v.product} · ${v.label} · ${v.sku}`,
      kind: "variant" as const,
    })),
  ];
  return (
    <>
      <AdminNavigation />
      <div className="admin-content">
        <h1>Promociones</h1>
        <p>
          Una oferta por línea, sin acumulación. Las fechas usan la hora de tu dispositivo. Los
          cupos solo se consumen al confirmar; cancelar libera el cupo reservado.
        </p>
        <form className="admin-search">
          <label>
            Buscar productos o variantes
            <input type="search" name="q" defaultValue={q} maxLength={100} />
          </label>
          <button className="admin-button">Buscar</button>
        </form>
        <p>
          Se muestran hasta 20 productos y 100 variantes del filtro. Busca por nombre o código para
          acotar los resultados.
        </p>
        <details>
          <summary>Nueva campaña</summary>
          <PromotionEditor options={options} />
        </details>
        {campaigns.map((c) => (
          <details key={c.id}>
            <summary>
              {c.name} · {c.isActive ? "Activa según vigencia" : "Desactivada"} · {c.unitsConsumed}/
              {c.unitLimit} unidades
            </summary>
            <PromotionEditor campaign={c} options={options} />
          </details>
        ))}
        {!campaigns.length && <p>No hay campañas. Los precios normales siguen vigentes.</p>}
      </div>
    </>
  );
}
