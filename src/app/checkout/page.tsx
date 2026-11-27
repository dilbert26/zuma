import { Suspense } from "react";
import { notFound } from "next/navigation";
import { shopEnabled } from "../../config/shop";
import { ShopCheckout } from "../../components/shop/pages";
export const metadata = { title: "Finalizar solicitud", robots: { index: false, follow: false } };
export default function Page() {
  if (!shopEnabled()) {
    notFound();
  }
  return (
    <Suspense fallback={<p className="container shop-section">Preparando tu resumen…</p>}>
      <ShopCheckout />
    </Suspense>
  );
}
