import type { Metadata } from "next";
import { Geist } from "next/font/google";
import { Suspense } from "react";
import { SiteHeader } from "../components/storefront/site-header";
import { SiteFooter } from "../components/storefront/site-footer";
import "./globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

export const metadata: Metadata = {
  title: { default: "Zuma · Tu esencia, a tu manera", template: "%s · Zuma" },
  description:
    "Vista previa de Zuma: perfumes, belleza y accesorios desde Santa Cruz de la Sierra. Productos y precios de demostración; compras no habilitadas.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="es" className={`${geistSans.variable} antialiased`}>
      <body>
        <a href="#contenido" className="skip-link">
          Saltar al contenido
        </a>
        <Suspense fallback={<div className="header-fallback">zuma</div>}>
          <SiteHeader />
        </Suspense>
        {children}
        <SiteFooter />
      </body>
    </html>
  );
}
