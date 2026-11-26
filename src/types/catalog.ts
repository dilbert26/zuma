// Contrato público explícito; los importes son cadenas de centavos, nunca costos.
export interface PublicTaxonomy {
  id: string;
  name: string;
  slug: string;
}

export interface PublicVariant {
  id: string;
  sku: string;
  label: string;
  regularPriceCents: string;
  availabilityMode: "stock" | "on_request";
}

export interface PublicProduct {
  id: string;
  name: string;
  slug: string;
  description: string;
  currency: "BOB";
  isFeatured: boolean;
  brand: PublicTaxonomy | null;
  category: PublicTaxonomy;
  primaryImage: { url: string; alt: string };
  images?: { url: string; alt: string }[];
  variants: PublicVariant[];
}
