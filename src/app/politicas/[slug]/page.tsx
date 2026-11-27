import { Suspense } from "react";
import { notFound } from "next/navigation";
import { shopEnabled } from "../../../config/shop";
import { ShopPolicy } from "../../../components/shop/pages";
async function Document({ params }: { params: Promise<{ slug: string }> }) {
  return <ShopPolicy slug={(await params).slug} />;
}
export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  if (!shopEnabled()) {
    notFound();
  }
  return (
    <Suspense fallback={<p className="container shop-section">Cargando información…</p>}>
      <Document params={params} />
    </Suspense>
  );
}
