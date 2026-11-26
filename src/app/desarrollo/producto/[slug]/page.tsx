import Link from "next/link";
import { notFound } from "next/navigation";
import { developmentCatalog } from "../../../../lib/development-catalog";
import { DevelopmentProduct } from "../../../../components/admin/public-product";
import { productInputSchema } from "../../../../schemas/catalog";
export default async function DevelopmentProductPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const repository = await developmentCatalog();
  const slug = productInputSchema.shape.slug.safeParse((await params).slug);
  if (!slug.success) {
    notFound();
  }
  const product = await repository.getPublicProductBySlug(slug.data);
  if (!product) {
    notFound();
  }
  return (
    <div className="admin-content">
      <Link href="/desarrollo/catalogo">← Catálogo de desarrollo</Link>
      <p className="admin-notice">Vista de datos de desarrollo. Pedidos y pagos deshabilitados.</p>
      <DevelopmentProduct product={product} />
    </div>
  );
}
