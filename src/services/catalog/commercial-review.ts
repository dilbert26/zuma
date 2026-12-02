import { catalogSourceItemSchema } from "../../schemas/catalog-import.ts";
import { approvalFiltersSchema, type ApprovalFilters } from "../../schemas/catalog-approval.ts";
import type { CatalogReviewRow } from "../../types/catalog-approval.ts";
import { digest } from "./import-manifest.ts";
import issues from "../../../data/catalogs/c18-2026/photo-batches/review-issues.json" with { type: "json" };

/** Datos internos del repositorio; jamás se envía evidencia arbitraria al cliente. */
export interface ReviewRecord {
  source_id: string;
  product_id: string;
  request_sha256: string;
  brand: string;
  commercial_code: string;
  evidence: unknown;
  specifications: unknown;
  name: string;
  status: string;
  category: string;
  brand_id: string;
  category_id: string;
  brand_active: boolean;
  category_active: boolean;
  primary_image_url: string | null;
  photo: CatalogReviewRow["photo"];
  variants: unknown[];
  approval: {
    operation_id: string;
    request_sha256: string;
    administrator_id: string;
    variant_id: string;
    provisional?: boolean;
    definitive?: boolean;
  } | null;
}
export function reviewRecord(record: ReviewRecord): CatalogReviewRow {
  const item = catalogSourceItemSchema.parse(record.evidence);
  if (
    digest(item) !== record.request_sha256 ||
    item.brand !== record.brand ||
    item.code !== record.commercial_code ||
    digest(item.specifications) !== digest(record.specifications)
  ) {
    throw new Error("Evidencia documental inconsistente");
  }
  const blockers = issues
    .filter((i) => i.brand === item.brand && i.code === item.code && i.blocksCommercialConversion)
    .map((i) => i.note);
  if (item.review.state !== "verified" || item.confidence !== "high") {
    blockers.push("Revisión documental pendiente");
  }
  if (!record.approval && record.variants.length) {
    blockers.push("El producto ya tiene variantes: requiere conciliación individual");
  }
  const importedName =
    item.name + (item.specifications.variant ? " — " + item.specifications.variant : "");
  if (record.name !== importedName) {
    blockers.push("La identidad del producto cambió respecto a la ficha importada");
  }
  const photo = record.photo?.url === record.primary_image_url ? record.photo : null;
  const warnings = [
    ...(!photo ? ["Sin fotografía principal verificada"] : []),
    ...(photo && Math.min(photo.width, photo.height) < 200
      ? ["Fotografía pequeña: revisar legibilidad y adecuación comercial"]
      : []),
    ...(item.specifications.kind === "set" || item.specifications.kind === "kit"
      ? ["El conjunto se vende como unidad propia; no descuenta existencias de sus componentes"]
      : []),
    ...(!record.brand_active || !record.category_active
      ? ["Marca o categoría inactiva: su activación requiere confirmación expresa"]
      : []),
  ];
  const revision = digest({
    sourceId: record.source_id,
    productId: record.product_id,
    source: record.request_sha256,
    name: record.name,
    status: record.status,
    brandId: record.brand_id,
    categoryId: record.category_id,
    photo: record.photo,
    image: record.primary_image_url,
    variants: record.variants,
  });
  const spec = item.specifications;
  return {
    sourceId: record.source_id,
    productId: record.product_id,
    revision,
    brand: item.brand,
    code: item.code,
    name: record.name,
    category: record.category,
    status: record.status,
    specifications: spec,
    historicalPrices: item.prices,
    pages: [...new Set(item.sources.map((s) => s.page))],
    photo,
    issues: blockers,
    warnings,
    approved: Boolean(record.approval),
    provisional: record.approval?.provisional === true && record.approval?.definitive !== true,
    commercialDefinitive: record.approval?.definitive === true,
    taxonomyActive: record.brand_active && record.category_active,
    proposedSku: `${item.brand.toUpperCase()}-${item.code}-${record.source_id.slice(0, 8).toUpperCase()}`,
    proposedLabel:
      [
        spec.variant,
        spec.presentation,
        spec.netContent ? `${spec.netContent.value} ${spec.netContent.unit}` : null,
      ]
        .filter(Boolean)
        .join(" · ")
        .slice(0, 120) || item.name.slice(0, 120),
  };
}
export function filterReviewRows(rows: CatalogReviewRow[], value: Partial<ApprovalFilters>) {
  const filters = approvalFiltersSchema.parse(value);
  return rows.filter(
    (r) =>
      (!filters.brand || r.brand === filters.brand) &&
      (!filters.category || r.category === filters.category) &&
      (!filters.q ||
        `${r.code} ${r.name}`
          .toLocaleLowerCase("es")
          .includes(filters.q.toLocaleLowerCase("es"))) &&
      (filters.photo === "all" ||
        (filters.photo === "missing"
          ? !r.photo
          : filters.photo === "small"
            ? r.photo && Math.min(r.photo.width, r.photo.height) < 200
            : Boolean(r.photo))) &&
      (filters.state === "all" ||
        (filters.state === "approved"
          ? r.approved
          : filters.state === "issues"
            ? Boolean(r.issues.length)
            : !r.approved)),
  );
}
