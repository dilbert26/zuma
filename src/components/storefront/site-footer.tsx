import Link from "next/link";
import { Icon } from "./icon";
export function SiteFooter() {
  return (
    <footer className="site-footer">
      <div className="container footer-main">
        <div>
          <Link href="/" className="footer-brand">
            zuma<span>Tu esencia, a tu manera.</span>
          </Link>
          <p>
            Perfumes, belleza y pequeños detalles.
            <br />
            Desde Santa Cruz de la Sierra, Bolivia.
          </p>
        </div>
        <div className="footer-links">
          <span className="eyebrow">EXPLORA</span>
          <Link href="/catalogo">Nuestra colección</Link>
          <Link href="/#ofertas">Ofertas de muestra</Link>
          <Link href="/#experiencia">La experiencia Zuma</Link>
        </div>
        <div className="footer-note">
          <Icon name="spark" size={24} />
          <h3>Estamos preparando algo bonito.</h3>
          <p>
            Esta es una vista de diseño. El catálogo real, las políticas de compra y la atención por
            WhatsApp se habilitarán después de su revisión.
          </p>
        </div>
      </div>
      <div className="container footer-bottom">
        <span>© Zuma · Vista previa de diseño</span>
        <span>Sin pedidos, pagos ni formularios de datos personales.</span>
      </div>
    </footer>
  );
}
