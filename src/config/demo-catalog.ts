import { formatBolivianos, parseCents } from "../services/pricing/money.ts";

/** Datos ficticios exclusivos de la revisión visual. No representan el catálogo real. */
export interface DemoVariant {
  id: string;
  label: string;
  priceCents: string;
}
export interface DemoProduct {
  slug: string;
  name: string;
  category: "perfumes" | "cuidado" | "maquillaje" | "accesorios";
  categoryLabel: string;
  description: string;
  image: string;
  imageAlt: string;
  tone: string;
  offer: boolean;
  previousPriceCents?: string;
  variants: readonly DemoVariant[];
}

export const demoProducts: readonly DemoProduct[] = [
  {
    slug: "rosa-de-seda",
    name: "Rosa de seda",
    category: "perfumes",
    categoryLabel: "Perfumes",
    description:
      "Una inspiración floral, delicada y luminosa. Un pequeño objeto para acompañar tu ritual de cada día.",
    image: "/demo/perfume.svg",
    imageAlt: "Ilustración de muestra de un perfume rosado con tapa dorada",
    tone: "rose",
    offer: true,
    previousPriceCents: "15900",
    variants: [
      { id: "30-ml", label: "30 ml", priceCents: "12900" },
      { id: "50-ml", label: "50 ml", priceCents: "17900" },
    ],
  },
  {
    slug: "luz-de-ambar",
    name: "Luz de ámbar",
    category: "cuidado",
    categoryLabel: "Cuidado facial",
    description:
      "Una pausa para ti. Este concepto de cuidado facial explora los tonos cálidos y la sencillez de un ritual personal.",
    image: "/demo/serum.svg",
    imageAlt: "Ilustración de muestra de un frasco ámbar con gotero",
    tone: "cream",
    offer: true,
    previousPriceCents: "11000",
    variants: [{ id: "30-ml", label: "30 ml", priceCents: "8900" }],
  },
  {
    slug: "beso-de-vino",
    name: "Beso de vino",
    category: "maquillaje",
    categoryLabel: "Maquillaje",
    description:
      "Un toque de color con carácter. Dos tonos ilustrativos para imaginar los pequeños detalles de tu estilo.",
    image: "/demo/lipstick.svg",
    imageAlt: "Ilustración de muestra de un labial en tono vino y estuche dorado",
    tone: "blush",
    offer: false,
    variants: [
      { id: "vino", label: "Vino suave", priceCents: "5500" },
      { id: "rosa", label: "Rosa antiguo", priceCents: "5500" },
    ],
  },
  {
    slug: "esencial-marfil",
    name: "Esencial marfil",
    category: "accesorios",
    categoryLabel: "Accesorios",
    description:
      "Líneas sencillas y un detalle dorado. Un accesorio imaginado para esos días que merecen algo especial.",
    image: "/demo/bag.svg",
    imageAlt: "Ilustración de muestra de un bolso pequeño en color marfil",
    tone: "sand",
    offer: false,
    variants: [
      { id: "marfil", label: "Marfil", priceCents: "15900" },
      { id: "rosa", label: "Rosa suave", priceCents: "15900" },
    ],
  },
];

export const demoCategories = [
  { id: "all", label: "Todo" },
  { id: "perfumes", label: "Perfumes" },
  { id: "cuidado", label: "Cuidado facial" },
  { id: "maquillaje", label: "Maquillaje" },
  { id: "accesorios", label: "Accesorios" },
] as const;

export function findDemoProduct(slug: string): DemoProduct | undefined {
  return demoProducts.find((product) => product.slug === slug);
}
export function demoPrice(cents: string): string {
  return `Bs ${formatBolivianos(parseCents(cents)).replace(".", ",")}`;
}
export function resolveDemoSelection(productSlug: unknown, variantId: unknown) {
  if (typeof productSlug !== "string" || typeof variantId !== "string") {
    return null;
  }
  const product = findDemoProduct(productSlug);
  const variant = product?.variants.find((item) => item.id === variantId);
  return product && variant ? { product, variant } : null;
}
