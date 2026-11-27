import Image from "next/image";
import Link from "next/link";
import { demoProducts } from "../config/demo-catalog.ts";
import { ProductCard } from "../components/storefront/product-card";
import { Icon } from "../components/storefront/icon";
import { Suspense } from "react";
import { shopEnabled } from "../config/shop";
import { ShopHome } from "../components/shop/pages";

export default function Home() {
  if (shopEnabled()) {
    return (
      <Suspense
        fallback={
          <main id="contenido" className="container shop-section">
            Preparando la colección…
          </main>
        }
      >
        <ShopHome />
      </Suspense>
    );
  }
  return (
    <main id="contenido">
      <section className="hero">
        <div className="container hero-grid">
          <div className="hero-copy">
            <p className="eyebrow">
              <span />
              BELLEZA, CON UN TOQUE TUYO
            </p>
            <h1>
              Tu esencia,
              <br />
              <em>a tu manera.</em>
            </h1>
            <p className="hero-description">
              Perfumes que inspiran, belleza que acompaña y pequeños detalles para celebrar quién
              eres.
            </p>
            <Link href="/catalogo" className="button button-wine">
              Descubre la colección
              <Icon name="arrow" size={19} />
            </Link>
            <div className="hero-signature">
              <span className="signature-line" />
              Pensado para ti, desde Santa Cruz.
            </div>
          </div>
          <div className="hero-visual">
            <Image
              src="/demo/ritual.svg"
              alt="Composición ilustrativa de perfumes y belleza en tonos rosados y crema; productos de demostración"
              width={740}
              height={700}
              preload
              sizes="(max-width: 760px) 100vw, 55vw"
            />
            <div className="hero-caption">
              <Icon name="spark" size={19} />
              <span>Lo especial está en los detalles.</span>
            </div>
            <span className="art-credit">ILUSTRACIÓN DE MUESTRA</span>
          </div>
        </div>
      </section>
      <div className="brand-strip">
        <div className="container">
          <span>Perfumes &amp; fragancias</span>
          <span className="strip-star">✧</span>
          <span>Cuidado personal</span>
          <span className="strip-star">✧</span>
          <span>Maquillaje</span>
          <span className="strip-star">✧</span>
          <span>Accesorios que enamoran</span>
        </div>
      </div>
      <section id="ofertas" className="section container">
        <div className="section-heading">
          <div>
            <p className="eyebrow">UN POCO DE INSPIRACIÓN</p>
            <h2>
              Detalles que <em>te encantarán.</em>
            </h2>
            <p>Una primera mirada a la colección que estamos imaginando.</p>
          </div>
          <Link href="/catalogo" className="text-link">
            Ver la colección
            <Icon name="arrow" size={18} />
          </Link>
        </div>
        <div className="product-grid">
          {demoProducts.map((product) => (
            <ProductCard key={product.slug} product={product} />
          ))}
        </div>
        <p className="section-disclaimer">
          Los conceptos, presentaciones y precios son ficticios. Las ofertas mostradas son ejemplos
          visuales, no promociones vigentes de Zuma.
        </p>
      </section>
      <section className="editorial-section">
        <div className="container editorial-grid">
          <div className="editorial-art" aria-hidden="true">
            <div className="editorial-orbit" />
            <Image
              src="/demo/perfume.svg"
              width={400}
              height={430}
              alt=""
              sizes="(max-width: 760px) 80vw, 35vw"
            />
            <span>
              un momento
              <br />
              <em>solo para ti.</em>
            </span>
          </div>
          <div className="editorial-copy">
            <p className="eyebrow">EL ARTE DE ELEGIRTE</p>
            <h2>
              No es solo belleza.
              <br />
              Es cómo <em>te hace sentir.</em>
            </h2>
            <p>
              Una fragancia que se vuelve tuya. Un color que habla por ti. Ese detalle que
              transforma un día cualquiera.
            </p>
            <p>
              En Zuma estamos preparando una selección para acompañar tus pequeños y grandes
              momentos.
            </p>
            <Link className="text-link" href="/catalogo">
              Encuentra tu inspiración
              <Icon name="arrow" size={18} />
            </Link>
          </div>
        </div>
      </section>
      <section id="experiencia" className="section container experience">
        <div className="center-heading">
          <p className="eyebrow">CERCA DE TI</p>
          <h2>
            Así será tu <em>experiencia Zuma.</em>
          </h2>
          <p>Un proceso sencillo y atención personal. Próximamente.</p>
        </div>
        <div className="experience-grid">
          <article>
            <span className="step-number">01</span>
            <h3>Descubre tu favorito</h3>
            <p>Explora perfumes, belleza y accesorios, y elige tu presentación.</p>
          </article>
          <article>
            <span className="step-number">02</span>
            <h3>Prepara tu selección</h3>
            <p>
              Cuando el flujo esté habilitado, podrás registrar tu solicitud sin crear una cuenta.
            </p>
          </article>
          <article>
            <span className="step-number">03</span>
            <h3>Conversemos por WhatsApp</h3>
            <p>Coordinaremos los detalles personalmente antes de confirmar la compra.</p>
          </article>
        </div>
        <div className="preview-note">
          <Icon name="spark" size={22} />
          <p>
            <strong>Hoy estamos revisando el diseño.</strong> Esta vista no registra pedidos,
            reservas ni pagos. Las políticas comerciales y el catálogo real siguen en preparación.
          </p>
        </div>
      </section>
    </main>
  );
}
