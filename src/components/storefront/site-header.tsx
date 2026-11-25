"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { Icon } from "./icon";

const links = [
  { href: "/", label: "Inicio" },
  { href: "/catalogo", label: "Colección" },
  { href: "/#ofertas", label: "Ofertas" },
  { href: "/#experiencia", label: "Conoce Zuma" },
];
export function SiteHeader() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="preview-bar">
        <span className="preview-dot" />
        Vista previa · productos y precios de muestra · compras no habilitadas
      </div>
      <header className="site-header">
        <div className="container header-inner">
          <Link className="brand" href="/" aria-label="Zuma, inicio" onClick={() => setOpen(false)}>
            zuma<span>BELLEZA QUE VA CONTIGO</span>
          </Link>
          <nav className="desktop-nav" aria-label="Navegación principal">
            {links.map((link) => (
              <Link
                key={link.label}
                href={link.href}
                aria-current={link.href === pathname ? "page" : undefined}
              >
                {link.label}
              </Link>
            ))}
          </nav>
          <div className="header-actions">
            <Link
              href="/solicitud"
              className="bag-link"
              aria-label="Ver mi selección de demostración"
              onClick={() => setOpen(false)}
            >
              <Icon name="bag" />
              <span>
                Mi selección<small>DEMO</small>
              </span>
            </Link>
            <button
              className="menu-button"
              type="button"
              aria-label={open ? "Cerrar menú" : "Abrir menú"}
              aria-expanded={open}
              aria-controls="mobile-navigation"
              onClick={() => setOpen(!open)}
            >
              <Icon name={open ? "close" : "menu"} />
            </button>
          </div>
        </div>
        {open && (
          <nav id="mobile-navigation" className="mobile-nav" aria-label="Navegación móvil">
            {links.map((link) => (
              <Link key={link.label} href={link.href} onClick={() => setOpen(false)}>
                {link.label}
                <Icon name="arrow" size={17} />
              </Link>
            ))}
          </nav>
        )}
      </header>
    </>
  );
}
