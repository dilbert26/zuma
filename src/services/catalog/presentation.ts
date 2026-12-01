import type { ShopProduct } from "../../schemas/commerce.ts";

export interface PresentationCatalog {
  products: ShopProduct[];
  photography: Record<string, { verified: boolean; family: string; clear?: boolean }>;
}
interface Candidate {
  product: ShopProduct;
  verified: boolean;
  clear: boolean;
  family: string;
}
function candidates(catalogs: PresentationCatalog[]) {
  const unique = new Map<string, Candidate>();
  for (const catalog of catalogs) {
    for (const product of catalog.products) {
      if (!unique.has(product.id)) {
        const metadata = catalog.photography[product.id];
        unique.set(product.id, {
          product,
          verified: metadata?.verified === true,
          clear: metadata?.clear === true,
          family: metadata?.family || product.name,
        });
      }
    }
  }
  return [...unique.values()];
}
const brand = (c: Candidate) => c.product.brand?.slug ?? "";
const family = (c: Candidate) => brand(c) + ":" + c.family.trim().toLocaleLowerCase("es");

/** Selección editorial en memoria sobre candidatos acotados del repositorio.
 * Nunca cambia destacados, fechas, precios, existencias ni aprobaciones. */
function select(pool: Candidate[], previous: Candidate[], limit: number, featured = false) {
  const chosen: Candidate[] = [];
  const used = new Set(previous.map((c) => c.product.id));
  while (chosen.length < limit) {
    const history = [...previous, ...chosen];
    const score = (c: Candidate) => [
      Number(!c.verified),
      history.filter((p) => brand(p) === brand(c)).length,
      Number(c.verified && !c.clear),
      history.filter((p) => family(p) === family(c)).length,
      history.filter((p) => p.product.category.slug === c.product.category.slug).length,
      Number(featured && !c.product.isFeatured),
    ];
    const available = pool.filter((c) => !used.has(c.product.id));
    available.sort((a, b) => {
      const left = score(a),
        right = score(b);
      for (let i = 0; i < left.length; i++) {
        if (left[i] !== right[i]) {
          return left[i] - right[i];
        }
      }
      return 0; // Conserva el orden estable del repositorio en empates.
    });
    if (!available.length) {
      break;
    }
    const next = available[0];
    chosen.push(next);
    used.add(next.product.id);
  }
  return chosen;
}
export function selectHomeProducts(catalogs: PresentationCatalog[], offers: PresentationCatalog) {
  const pool = candidates(catalogs);
  // Reservar ofertas válidas antes de llenar las otras secciones evita duplicarlas.
  const discounted = select(candidates([offers]), [], 8);
  const featured = select(pool, discounted, 8, true);
  const newest = select(pool, [...discounted, ...featured], 8);
  return {
    featured: featured.map((c) => c.product),
    offers: discounted.map((c) => c.product),
    newest: newest.map((c) => c.product),
  };
}
export function selectRelatedProducts(catalog: PresentationCatalog, currentId: string) {
  return select(
    candidates([catalog]).filter((c) => c.product.id !== currentId),
    [],
    4,
  ).map((c) => c.product);
}
