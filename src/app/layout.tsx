import type { Metadata } from "next";
import { Geist } from "next/font/google";
import { Suspense } from "react";
import { SiteHeader } from "../components/storefront/site-header";
import { SiteFooter } from "../components/storefront/site-footer";
import "./globals.css";
import "./shop.css";
import { shopEnabled, publicShopOrigin } from "../config/shop";
import { ShopHeader, ShopFooter } from "../components/shop/frame";
export const maxDuration = 60;

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "Zuma · Tu esencia, a tu manera", template: "%s · Zuma" },
  description: shopEnabled()
    ? "Perfumes, cosméticos y accesorios. Descubre la colección de Zuma y registra tu solicitud de compra."
    : "Vista previa de Zuma: perfumes, belleza y accesorios desde Santa Cruz de la Sierra. Productos y precios de demostración; compras no habilitadas.",
  metadataBase: publicShopOrigin(),
  robots: {
    index:
      process.env.ZUMA_ENVIRONMENT === "production" && process.env.ZUMA_SEARCH_INDEXING === "true",
    follow:
      process.env.ZUMA_ENVIRONMENT === "production" && process.env.ZUMA_SEARCH_INDEXING === "true",
  },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es" className={`${geistSans.variable} antialiased`}>
      <body>
        <a href="#contenido" className="skip-link">
          Saltar al contenido
        </a>
        <Suspense fallback={<div className="header-fallback">zuma</div>}>
          {shopEnabled() ? <ShopHeader /> : <SiteHeader />}
        </Suspense>
        {children}
        <Suspense fallback={<footer className="container shop-section">Zuma</footer>}>
          {shopEnabled() ? <ShopFooter /> : <SiteFooter />}
        </Suspense>
      </body>
    </html>
  );
}
