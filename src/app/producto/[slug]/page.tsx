import type { Metadata } from "next";
import Image from "next/image";
import Link from "next/link";
import { notFound } from "next/navigation";
import { demoProducts, findDemoProduct } from "../../../config/demo-catalog.ts";
import { VariantPreview } from "../../../components/storefront/variant-preview";
import { ProductCard } from "../../../components/storefront/product-card";
import { Suspense } from "react";
import { shopEnabled } from "../../../config/shop";
import { ShopDetail } from "../../../components/shop/pages";
import { shopRuntime } from "../../../lib/shop";
import { connection } from "next/server";
export function generateStaticParams() {
  if (shopEnabled()) {
    return [{ slug: "catalogo-pendiente" }];
  }
  return demoProducts.map((product) => ({ slug: product.slug }));
}
async function CommercialProduct({ params }: Pick<PageProps<"/producto/[slug]">, "params">) {
  return <ShopDetail slug={(await params).slug} />;
}
export async function generateMetadata({
  params,
}: PageProps<"/producto/[slug]">): Promise<Metadata> {
  if (shopEnabled()) {
    await connection();
    const { commerce } = await shopRuntime();
    const product = await commerce.product((await params).slug);
    return {
      title: product?.name ?? "Producto no disponible",
      description: product?.description.slice(0, 155),
    };
  }
  const product = findDemoProduct((await params).slug);
  return { title: product ? `${product.name} · Muestra` : "Producto no encontrado" };
}
export default async function ProductPage({ params }: PageProps<"/producto/[slug]">) {
  if (shopEnabled()) {
    return (
      <Suspense
        fallback={
          <main id="contenido" className="container shop-section">
            Preparando el producto…
          </main>
        }
      >
        <CommercialProduct params={params} />
      </Suspense>
    );
  }
  const product = findDemoProduct((await params).slug);
  if (!product) {
    notFound();
  }
  return (
    <main id="contenido" className="container product-page">
      <nav className="breadcrumbs" aria-label="Ruta de navegación">
        <Link href="/">Inicio</Link>
        <span>/</span>
        <Link href="/catalogo">Colección</Link>
        <span>/</span>
        <span>{product.name}</span>
      </nav>
      <div className="product-detail">
        <div className={`detail-art tone-${product.tone}`}>
          <span className="product-badge">CONCEPTO DE DEMOSTRACIÓN</span>
          <Image
            src={product.image}
            alt={product.imageAlt}
            width={620}
            height={670}
            preload
            sizes="(max-width: 760px) 100vw, 50vw"
          />
        </div>
        <div className="detail-copy">
          <p className="eyebrow">{product.categoryLabel}</p>
          <h1>{product.name}</h1>
          <p className="detail-description">{product.description}</p>
          <VariantPreview product={product} />
          <div className="detail-notes">
            <p>
              <strong>Acerca de esta muestra</strong>
            </p>
            <p>
              Nombre, presentación e ilustración ficticios. La marca, composición, disponibilidad y
              condiciones reales se definirán al incorporar el catálogo comercial.
            </p>
          </div>
        </div>
      </div>
      <section className="related-section">
        <div className="section-heading">
          <div>
            <p className="eyebrow">SIGUE EXPLORANDO</p>
            <h2>
              Otros pequeños <em>flechazos.</em>
            </h2>
          </div>
          <Link href="/catalogo" className="text-link">
            Ver todo
          </Link>
        </div>
        <div className="product-grid related-grid">
          {demoProducts
            .filter((item) => item.slug !== product.slug)
            .map((item) => (
              <ProductCard key={item.slug} product={item} />
            ))}
        </div>
      </section>
    </main>
  );
}
