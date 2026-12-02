import Link from "next/link";
import Image from "next/image";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { shopRuntime } from "../../lib/shop";
import { ProductBuy } from "./product-buy";
import { Checkout } from "./checkout";
import { formatBolivianos } from "../../services/pricing/money";
import type { ShopProduct } from "../../schemas/commerce";
import { photoUrl } from "../../schemas/product-photos";
import { ProductGallery } from "./product-gallery";
import { isProvisionalSku, PROVISIONAL_LABEL } from "../../config/provisional-catalog";
import { demoCheckoutEnabled } from "../../config/demo-checkout";
import { catalogPageInput, catalogPageLink } from "../../lib/shop-catalog";
import { selectHomeProducts, selectRelatedProducts } from "../../services/catalog/presentation";

export function ShopCard({ product }: { product: ShopProduct }) {
  const price = product.variants.reduce(
    (a, v) =>
      BigInt(v.sellingPriceCents ?? v.regularPriceCents) < a
        ? BigInt(v.sellingPriceCents ?? v.regularPriceCents)
        : a,
    BigInt(product.variants[0].sellingPriceCents ?? product.variants[0].regularPriceCents),
  );
  const stock = product.variants.some(
    (v) => v.availabilityMode === "on_request" || (v.available ?? 0) > 0,
  );
  return (
    <article className="shop-product-card">
      <Link href={`/producto/${product.slug}`} className="shop-product-image">
        <Image
          src={product.primaryImage.url}
          alt={product.primaryImage.alt}
          width={560}
          height={640}
          sizes="(max-width: 640px) 48vw, 25vw"
          unoptimized
        />
        {!stock && <span className="shop-badge">Agotado</span>}
        {stock &&
          (product.variants.some(
            (v) => BigInt(v.sellingPriceCents ?? v.regularPriceCents) < BigInt(v.regularPriceCents),
          ) ? (
            <span className="shop-badge">Oferta</span>
          ) : (
            product.isFeatured && <span className="shop-badge">Destacado</span>
          ))}
      </Link>
      <div className="shop-product-copy">
        {product.variants.some((v) => isProvisionalSku(v.sku)) && (
          <p className="shop-muted">{PROVISIONAL_LABEL}</p>
        )}
        <p className="eyebrow">{product.brand?.name ?? product.category.name}</p>
        <h3>
          <Link href={`/producto/${product.slug}`}>{product.name}</Link>
        </h3>
        <p>
          {product.variants.length > 1 ? "Desde " : ""}
          <strong>Bs {formatBolivianos(price)}</strong>
        </p>
        <p className="shop-muted">
          {product.variants.length}{" "}
          {product.variants.length === 1 ? "presentación" : "presentaciones"}
        </p>
        <Link
          className="shop-text-button"
          href={`/producto/${product.slug}`}
          aria-label={`Elegir presentación de ${product.name}`}
        >
          Elegir presentación →
        </Link>
      </div>
    </article>
  );
}
export async function ShopHome() {
  await connection();
  const { commerce } = await shopRuntime(),
    [config, newest, offers, ...brands] = await Promise.all([
      commerce.configuration(),
      commerce.catalog({ sort: "newest", photoPriority: true }),
      commerce.catalog({ offers: true }),
      ...["esika", "cyzone", "lbel"].map((brand) =>
        commerce.catalog({ brand, sort: "newest", photoPriority: true }),
      ),
    ]);
  const selection = selectHomeProducts([...brands, newest], offers);
  return (
    <main id="contenido">
      <section className="shop-hero">
        <div className="container">
          <p className="eyebrow">PERFUMES · BELLEZA · ACCESORIOS</p>
          <h1>{config.heroTitle}</h1>
          <p>
            {config.heroText ||
              "Descubre nuestra colección y encuentra ese detalle especial para ti."}
          </p>
          <Link href="/catalogo" className="button button-wine">
            Explorar la colección →
          </Link>
          <span className="shop-hero-seal">
            Elegido con cariño
            <br />
            Desde Santa Cruz
          </span>
        </div>
      </section>
      {config.announcement && <div className="shop-announcement">{config.announcement}</div>}
      <section className="container shop-section">
        <div className="shop-section-title">
          <div>
            <p className="eyebrow">ENCUENTRA LO TUYO</p>
            <h2>
              Tu próximo <em>favorito.</em>
            </h2>
          </div>
          <Link href="/catalogo">Toda la colección →</Link>
        </div>
        <nav className="shop-category-list" aria-label="Categorías">
          {newest.categories.map((c) => (
            <Link key={c.id} href={`/catalogo?categoria=${c.slug}`}>
              {c.name} ↗
            </Link>
          ))}
        </nav>
      </section>
      {selection.featured.length > 0 && (
        <section className="container shop-section">
          <div className="shop-section-title">
            <h2>
              Nuestros <em>destacados.</em>
            </h2>
            <Link href="/catalogo">Ver todos →</Link>
          </div>
          <div className="shop-product-grid">
            {selection.featured.map((p) => (
              <ShopCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}
      {selection.offers.length > 0 && (
        <section className="container shop-section">
          <div className="shop-section-title">
            <h2>
              Precios para <em>enamorarte.</em>
            </h2>
            <Link href="/catalogo?ofertas=1">Ver ofertas →</Link>
          </div>
          <p className="shop-muted">
            Ofertas sujetas a vigencia y cupos al confirmar tu solicitud.
          </p>
          <div className="shop-product-grid">
            {selection.offers.map((p) => (
              <ShopCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}
      <section className="container shop-section">
        <p className="eyebrow">RECIÉN LLEGADOS</p>
        <h2>
          Algo nuevo para <em>descubrir.</em>
        </h2>
        {selection.newest.length ? (
          <div className="shop-product-grid">
            {selection.newest.map((p) => (
              <ShopCard key={p.id} product={p} />
            ))}
          </div>
        ) : (
          <div className="shop-empty">
            <h3>Estamos preparando la colección.</h3>
            <p>Pronto encontrarás aquí nuestros productos publicados.</p>
          </div>
        )}
      </section>
      <section className="shop-service-strip container">
        <article>
          <h3>Sin crear una cuenta</h3>
          <p>Elige tus productos y registra tu solicitud como invitada.</p>
        </article>
        <article>
          <h3>Atención cercana</h3>
          <p>Coordinamos contigo por WhatsApp después de registrar la solicitud.</p>
        </article>
        <article>
          <h3>Todo claro</h3>
          <p>Revisa precios, entrega y pago antes de confirmar tu selección.</p>
        </article>
      </section>
    </main>
  );
}
export async function ShopCatalog({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await connection();
  const input = catalogPageInput(await searchParams);
  const { commerce } = await shopRuntime();
  const data = await commerce.catalog(input);
  const link = (next: number) => catalogPageLink(input, next);
  return (
    <main id="contenido" className="container shop-section">
      <p className="eyebrow">ELIGE LO QUE TE HACE SENTIR BIEN</p>
      <h1>
        Nuestra <em>colección.</em>
      </h1>
      <form className="shop-filters" action="/catalogo" role="search" aria-label="Filtrar catálogo">
        <label>
          Buscar
          <input
            name="q"
            type="search"
            defaultValue={input.search}
            maxLength={100}
            placeholder="Nombre, marca o código"
          />
        </label>
        <label>
          Categoría
          <select name="categoria" defaultValue={input.category}>
            <option value="">Todas</option>
            {data.categories.map((c) => (
              <option key={c.id} value={c.slug}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Marca
          <select name="marca" defaultValue={input.brand}>
            <option value="">Todas</option>
            {data.brands.map((b) => (
              <option key={b.id} value={b.slug}>
                {b.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Ordenar
          <select name="orden" defaultValue={input.explicitOrder ? input.sort : ""}>
            <option value="">Recomendados</option>
            <option value="relevance">Destacados</option>
            <option value="newest">Novedades</option>
            <option value="price_asc">Menor precio</option>
            <option value="price_desc">Mayor precio</option>
          </select>
        </label>
        <label className="shop-filter-check">
          <input type="checkbox" name="ofertas" value="1" defaultChecked={input.offers} />
          Con oferta vigente
        </label>
        <label className="shop-filter-check">
          <input
            type="checkbox"
            name="disponibles"
            value="1"
            defaultChecked={input.availableOnly}
          />
          Disponibles o por encargo
        </label>
        <button className="button button-wine">Buscar</button>
        <Link href="/catalogo" className="shop-text-button">
          Quitar filtros
        </Link>
      </form>
      <p className="shop-muted">{data.total} productos · precios en bolivianos</p>
      {data.page !== input.page && (
        <p role="status">
          Esa página ya no está disponible. Mostramos la primera página con tus filtros.
        </p>
      )}
      {data.products.length ? (
        <div className="shop-product-grid">
          {data.products.map((p) => (
            <ShopCard key={p.id} product={p} />
          ))}
        </div>
      ) : (
        <section className="shop-empty">
          <h2>No encontramos productos con esos filtros.</h2>
          <Link href="/catalogo">Quitar filtros</Link>
        </section>
      )}
      <nav className="shop-pagination" aria-label="Páginas del catálogo">
        {data.page > 1 && <Link href={link(data.page - 1)}>← Anterior</Link>}
        <span aria-current="page">
          Página {data.page} de {Math.max(1, Math.ceil(data.total / 24))}
        </span>
        {data.page * 24 < data.total && <Link href={link(data.page + 1)}>Siguiente →</Link>}
      </nav>
    </main>
  );
}
export async function ShopDetail({ slug }: { slug: string }) {
  await connection();
  const { commerce } = await shopRuntime(),
    product = await commerce.product(slug);
  if (!product) {
    notFound();
  }
  const [gallery, related] = await Promise.all([
    commerce.gallery(product.id),
    commerce.catalog({ category: product.category.slug }),
  ]);
  const recommendations = selectRelatedProducts(related, product.id);
  return (
    <main id="contenido" className="container shop-section">
      <nav className="shop-breadcrumb" aria-label="Ubicación">
        <Link href="/catalogo">Catálogo</Link> /{" "}
        <Link href={`/catalogo?categoria=${product.category.slug}`}>{product.category.name}</Link>
      </nav>
      <div className="shop-detail">
        <ProductGallery
          key={product.id}
          images={[
            product.primaryImage,
            ...gallery.map((photo) => ({ url: photoUrl(photo.key), alt: photo.alt })),
          ].filter(
            (image, index, all) => all.findIndex((other) => other.url === image.url) === index,
          )}
        />
        <section>
          <p className="eyebrow">{product.brand?.name ?? product.category.name}</p>
          <h1>{product.name}</h1>
          {product.variants.some((v) => isProvisionalSku(v.sku)) && (
            <p className="admin-notice">
              {PROVISIONAL_LABEL}. Existencias simuladas e importes de campaña para pruebas, sin
              aprobación comercial.
            </p>
          )}
          <p className="shop-description">{product.description}</p>
          <ProductBuy product={product} />
          <details className="shop-details">
            <summary>Entrega, cancelaciones y devoluciones</summary>
            <p>Revisa las condiciones publicadas para coordinar tu solicitud.</p>
            <Link href="/politicas/entregas">Entregas y recojo</Link> ·{" "}
            <Link href="/politicas/devoluciones">Cambios y devoluciones</Link>
          </details>
        </section>
      </div>
      {recommendations.length > 0 && (
        <section className="shop-section">
          <h2>
            También podría <em>gustarte.</em>
          </h2>
          <div className="shop-product-grid">
            {recommendations.map((p) => (
              <ShopCard key={p.id} product={p} />
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
export async function ShopCheckout() {
  await connection();
  const { commerce } = await shopRuntime(),
    [config, methods] = await Promise.all([commerce.configuration(), commerce.methods()]);
  return (
    <Checkout
      delivery={methods.delivery}
      payment={methods.payment}
      enabled={config.checkoutEnabled}
      demo={demoCheckoutEnabled()}
    />
  );
}
export async function ShopPolicy({ slug }: { slug: string }) {
  await connection();
  const { commerce } = await shopRuntime(),
    policy = (await commerce.policies()).find((p) => p.slug === slug),
    seller = await commerce.sellerProfile(),
    config = await commerce.configuration();
  if (!policy) {
    notFound();
  }
  return (
    <main id="contenido" className="container shop-policy">
      <p className="eyebrow">INFORMACIÓN COMERCIAL</p>
      <h1>{policy.versionId ? policy.publishedTitle : "Documento pendiente de publicación"}</h1>
      {seller.profile.legalName && (
        <section aria-label="Datos del vendedor">
          <h2>Vendedor en Bolivia</h2>
          <p>{seller.profile.legalName}</p>
          <p>{seller.profile.address}</p>
          {seller.profile.taxIdentifier && <p>NIT: {seller.profile.taxIdentifier}</p>}
          <p>{seller.profile.billingInstructions}</p>
          <p>Atención: {seller.profile.serviceHours}</p>
          <p>Contacto: {config.contactEmail}</p>
          <p>Reclamaciones: {seller.profile.complaintsEmail}</p>
        </section>
      )}
      {policy.versionId ? (
        <>
          <p className="shop-muted">
            Versión {policy.version} · {new Date(policy.publishedAt).toLocaleDateString("es-BO")}
          </p>
          <div className="shop-policy-content">{policy.content}</div>
        </>
      ) : (
        <p>
          Este documento está pendiente de publicación. Las solicitudes no estarán habilitadas hasta
          completar las políticas.
        </p>
      )}
    </main>
  );
}
