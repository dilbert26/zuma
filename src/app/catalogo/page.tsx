import type { Metadata } from "next";
import Link from "next/link";
import { CatalogPreview } from "../../components/storefront/catalog-preview";
export const metadata: Metadata = { title: "Nuestra colección" };
export default function CatalogPage() {
  return (
    <main id="contenido" className="container catalog-page">
      <nav className="breadcrumbs" aria-label="Ruta de navegación">
        <Link href="/">Inicio</Link>
        <span>/</span>
        <span>Colección</span>
      </nav>
      <div className="catalog-heading">
        <p className="eyebrow">ENCUENTRA ESE PEQUEÑO ALGO</p>
        <h1>
          Una colección,
          <br className="mobile-break" />
          <em> muchas formas de ser tú.</em>
        </h1>
        <p>
          Explora estos conceptos de perfumes, belleza y accesorios.
          <br />
          Cada producto, precio e ilustración es una muestra para revisar el diseño.
        </p>
      </div>
      <CatalogPreview />
      <div className="preview-note">
        <p>
          <strong>Colección de demostración.</strong> No indica marcas, existencias ni promociones
          reales. Las compras no están habilitadas.
        </p>
      </div>
    </main>
  );
}
