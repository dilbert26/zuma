import { adminCatalogProductSchema } from "../../schemas/catalog.ts";
import type { PublicProduct } from "../../types/catalog";

/** Lista permitida de campos; no usar spreads del agregado privado. */
export function toPublicProduct(input: unknown): PublicProduct | null {
  const product = adminCatalogProductSchema.parse(input);
  if (
    product.status !== "published" ||
    !product.category.isActive ||
    (product.brand !== null && !product.brand.isActive)
  ) {
    return null;
  }
  const image = product.primaryImage;
  if (!image) {
    throw new Error("Producto publicado sin fotografía");
  }
  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    description: product.description,
    currency: "BOB",
    isFeatured: product.isFeatured,
    brand: product.brand
      ? { id: product.brand.id, name: product.brand.name, slug: product.brand.slug }
      : null,
    category: {
      id: product.category.id,
      name: product.category.name,
      slug: product.category.slug,
    },
    primaryImage: { url: image.url, alt: image.alt },
    variants: product.variants
      .filter((variant) => variant.isActive)
      .map((variant) => ({
        id: variant.id,
        sku: variant.sku,
        label: variant.label,
        regularPriceCents: variant.regularPriceCents,
        availabilityMode: variant.availabilityMode,
      })),
  };
}
