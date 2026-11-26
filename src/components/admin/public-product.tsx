import Link from "next/link";
import Image from "next/image";
import type { PublicProduct } from "../../types/catalog";
import { formatBolivianos, parseCents } from "../../services/pricing/money";
export function DevelopmentProduct({ product }: { product: PublicProduct }) {
  return (
    <article className="admin-card">
      <Image
        src={product.primaryImage.url}
        alt={product.primaryImage.alt}
        width={600}
        height={600}
        unoptimized
        referrerPolicy="no-referrer"
        style={{
          width: "100%",
          height: "280px",
          objectFit: "contain",
          borderRadius: "10px",
          background: "#f8f3eb",
        }}
      />
      <span className="admin-eyebrow">{product.brand?.name ?? product.category.name}</span>
      <h2>
        <Link href={`/desarrollo/producto/${product.slug}`}>{product.name}</Link>
      </h2>
      <p style={{ whiteSpace: "pre-line", marginTop: "16px" }}>{product.description}</p>
      <ul>
        {product.variants.map((variant) => (
          <li key={variant.id}>
            <strong>
              {variant.label} · Bs {formatBolivianos(parseCents(variant.regularPriceCents))}
            </strong>
            <small>
              {variant.availabilityMode === "on_request"
                ? "Por encargo · sin solicitudes habilitadas"
                : "Stock · existencias aún no verificables"}
            </small>
          </li>
        ))}
      </ul>
      <p className="admin-muted">Vista de desarrollo. No acepta compras ni reserva productos.</p>
    </article>
  );
}
