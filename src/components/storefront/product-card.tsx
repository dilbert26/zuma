import Image from "next/image";
import Link from "next/link";
import type { DemoProduct } from "../../config/demo-catalog";
import { demoPrice } from "../../config/demo-catalog.ts";
import { Icon } from "./icon";
export function ProductCard({ product }: { product: DemoProduct }) {
  return (
    <article className="product-card">
      <Link
        href={`/producto/${product.slug}`}
        className={`product-art tone-${product.tone}`}
        aria-label={`Ver ${product.name}, producto de demostración`}
      >
        <span className="product-badge">
          {product.offer ? "PRECIO ESPECIAL · DEMO" : "MUESTRA VISUAL"}
        </span>
        <Image
          src={product.image}
          width={480}
          height={520}
          alt={product.imageAlt}
          sizes="(max-width: 640px) 50vw, (max-width: 1000px) 45vw, 25vw"
        />
        <span className="product-art-arrow">
          <Icon name="arrow" size={18} />
        </span>
      </Link>
      <div className="product-info">
        <p className="product-category">{product.categoryLabel}</p>
        <h3>
          <Link href={`/producto/${product.slug}`}>{product.name}</Link>
        </h3>
        <p className="variant-preview">
          {product.variants.map((variant) => variant.label).join(" · ")}
        </p>
        <div className="product-price">
          <strong>{demoPrice(product.variants[0].priceCents)}</strong>
          {product.previousPriceCents && <del>{demoPrice(product.previousPriceCents)}</del>}
        </div>
        <span className="sample-label">Precio ilustrativo</span>
      </div>
    </article>
  );
}
