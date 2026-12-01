import Link from "next/link";
import { shopRuntime } from "../../lib/shop";
import { ShopCartLink } from "./header-cart";
import { connection } from "next/server";
import { provisionalCatalogEnabled, PROVISIONAL_LABEL } from "../../config/provisional-catalog";
export async function ShopHeader() {
  await connection();
  const { commerce } = await shopRuntime(),
    config = await commerce.configuration();
  return (
    <header className="shop-header">
      {provisionalCatalogEnabled() && (
        <p className="shop-top-note">
          {PROVISIONAL_LABEL} · Entorno local de desarrollo. Sin ventas ni pagos reales.
        </p>
      )}
      <div className="container shop-header-row">
        <Link href="/" className="shop-logo" aria-label="Zuma, inicio">
          zuma<span>Tu esencia, a tu manera</span>
        </Link>
        <nav aria-label="Principal">
          <Link href="/catalogo">Colección</Link>
          <Link href="/catalogo?orden=newest">Novedades</Link>
          <Link href="/pedido">Mi solicitud</Link>
        </nav>
        <ShopCartLink />
      </div>
      <form
        action="/catalogo"
        className="container shop-header-search"
        role="search"
        aria-label="Buscar en la tienda"
      >
        <label htmlFor="shop-search" className="sr-only">
          Buscar productos
        </label>
        <input
          id="shop-search"
          type="search"
          name="q"
          maxLength={100}
          placeholder="Encuentra tu perfume, marca o favorito…"
        />
        <button aria-label="Buscar">Buscar →</button>
      </form>
      {config.announcement && <p className="shop-top-note">{config.announcement}</p>}
    </header>
  );
}
export async function ShopFooter() {
  await connection();
  const { commerce } = await shopRuntime(),
    config = await commerce.configuration();
  return (
    <footer className="shop-footer">
      <div className="container shop-footer-grid">
        <section>
          <Link href="/" className="shop-logo">
            zuma
          </Link>
          <p>Perfumes, belleza y detalles especiales.</p>
          <p>{config.city}</p>
          {config.contactEmail && (
            <a href={`mailto:${config.contactEmail}`}>{config.contactEmail}</a>
          )}
          {config.whatsapp && (
            <a href={`https://wa.me/${config.whatsapp}`} target="_blank" rel="noopener noreferrer">
              Atención por WhatsApp ↗
            </a>
          )}
        </section>
        <nav aria-label="Información comercial">
          {[
            ["privacidad", "Privacidad"],
            ["condiciones", "Condiciones de compra"],
            ["entregas", "Entregas y recojo"],
            ["cancelaciones", "Cancelaciones"],
            ["devoluciones", "Cambios y devoluciones"],
          ].map(([slug, label]) => (
            <Link key={slug} href={`/politicas/${slug}`}>
              {label}
            </Link>
          ))}
        </nav>
        <section>
          <h2>Una compra con atención personal</h2>
          <p>
            Tu solicitud queda registrada en Zuma antes de coordinar por WhatsApp. Ningún pedido se
            marca pagado automáticamente.
          </p>
          <Link href="/admin">Acceso administrativo</Link>
        </section>
      </div>
      <p className="container shop-copyright">
        © {new Date().getFullYear()} {config.name}. Todos los precios en Bs.
      </p>
    </footer>
  );
}
