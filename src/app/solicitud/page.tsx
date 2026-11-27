import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import Image from "next/image";
import { resolveDemoSelection, demoPrice } from "../../config/demo-catalog.ts";
import { Icon } from "../../components/storefront/icon";
import { redirect } from "next/navigation";
import { shopEnabled } from "../../config/shop";
export const metadata: Metadata = { title: "Tu selección de muestra" };
async function Selection({ searchParams }: PageProps<"/solicitud">) {
  const params = await searchParams;
  const selection = resolveDemoSelection(params.producto, params.variante);
  return (
    <>
      {selection ? (
        <div className="selection-item">
          <div className={`selection-art tone-${selection.product.tone}`}>
            <Image
              src={selection.product.image}
              alt={selection.product.imageAlt}
              width={200}
              height={220}
            />
          </div>
          <div>
            <p className="product-category">MUESTRA SELECCIONADA</p>
            <h2>{selection.product.name}</h2>
            <p>{selection.variant.label}</p>
            <strong>{demoPrice(selection.variant.priceCents)}</strong>
            <span className="sample-label">Precio ilustrativo</span>
          </div>
        </div>
      ) : (
        <div className="selection-empty">
          <Icon name="bag" size={40} />
          <h2>Tu inspiración empieza en la colección.</h2>
          <p>Elige una muestra para ver cómo se presentará tu selección.</p>
        </div>
      )}
      <div className="selection-warning">
        <h2>Esto no es un pedido.</h2>
        <p>
          No se ha registrado ninguna solicitud ni reservado inventario. No se cobra, no se
          solicitan tus datos y no se abre WhatsApp.
        </p>
        <p>
          El flujo real se habilitará cuando estén verificados los pedidos, el inventario y las
          políticas de privacidad.
        </p>
      </div>
      <Link href="/catalogo" className="button button-wine">
        Seguir explorando
        <Icon name="arrow" size={19} />
      </Link>
    </>
  );
}
export default function SelectionPage(props: PageProps<"/solicitud">) {
  if (shopEnabled()) {
    redirect("/checkout");
  }
  return (
    <main id="contenido" className="container selection-page">
      <p className="eyebrow">SOLO PARA IMAGINAR</p>
      <h1>
        Tu selección <em>de muestra.</em>
      </h1>
      <p className="selection-intro">Una vista del diseño. Sin compra ni compromiso.</p>
      <Suspense fallback={<p className="selection-empty">Preparando tu muestra…</p>}>
        <Selection {...props} />
      </Suspense>
    </main>
  );
}
