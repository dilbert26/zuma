import Link from "next/link";
import { developmentCatalog } from "../../../lib/development-catalog";
import { DevelopmentProduct } from "../../../components/admin/public-product";
export default async function DevelopmentCatalogPage() {
  const repository = await developmentCatalog();
  const products = await repository.listPublicProducts();
  return (
    <div className="admin-content">
      <span className="admin-eyebrow">ZUMA · CATÁLOGO DE DESARROLLO</span>
      <h1>
        Tu próxima <em>esencia.</em>
      </h1>
      <p className="admin-notice">
        Datos del proyecto independiente de desarrollo. No son la oferta comercial de Zuma. Solo
        productos publicados, categorías y marcas activas y variantes activas. Las existencias no
        están implementadas; ninguna compra está habilitada.
      </p>
      <div className="admin-grid">
        {products.map((product) => (
          <DevelopmentProduct key={product.id} product={product} />
        ))}
      </div>
      {!products.length && (
        <section className="admin-empty">
          <h2>Estamos preparando la colección</h2>
          <p>Aún no hay productos publicados en desarrollo.</p>
        </section>
      )}
      <p className="admin-muted">
        Hasta cien productos · <Link href="/admin">Administración</Link> ·{" "}
        <Link href="/">Demostración independiente</Link>
      </p>
    </div>
  );
}
