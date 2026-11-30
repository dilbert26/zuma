import { createHash } from "node:crypto";
import type { CatalogSourceItem } from "../../schemas/catalog-import.ts";
import { reviewRecord, type ReviewRecord } from "./commercial-review.ts";
import { digest, sourceUuid } from "./import-manifest.ts";
import { PROVISIONAL_PURPOSE, PROVISIONAL_SKU_PREFIX } from "../../config/provisional-catalog.ts";

const harmlessIndividualNotes = new Set([
  "Incluye colgante; no incluye productos; hasta agotar existencias.",
  "Válido hasta agotar existencias. No incluye productos.",
  "Diseño puede variar; capacidad máxima1kg no es contenido ni peso de producto.",
]);
export function provisionalPrice(item: CatalogSourceItem) {
  const candidates = item.prices.filter((p) => {
    const set = ["set", "kit"].includes(item.specifications.kind);
    if (p.minimumQuantity !== null) {
      return false;
    }
    return set
      ? p.kind === "set" && p.basis === "bundle_total"
      : p.kind === "individual" &&
          p.basis === "per_item" &&
          (!p.conditions || harmlessIndividualNotes.has(p.conditions));
  });
  // Un precio normal de un componente nunca se convierte en precio del set.
  const promotional = candidates.filter(
    (p) => p.campaignCents && BigInt(p.campaignCents) > BigInt(0),
  );
  const normal = candidates.filter(
    (p) => !p.conditions && p.regularCents && BigInt(p.regularCents) > BigInt(0),
  );
  const chosen = promotional.length ? promotional : normal;
  const field = promotional.length ? "campaignCents" : "regularCents";
  const prices = [...new Set(chosen.map((p) => p[field]!))];
  if (prices.length !== 1) {
    return {
      eligible: false as const,
      reason:
        prices.length > 1
          ? "conflicting_prices"
          : item.prices.every((p) => !p.campaignCents && !p.regularCents)
            ? "missing_price"
            : "conditional_or_unspecified_price",
    };
  }
  const cents = prices[0];
  return {
    eligible: true as const,
    cents,
    costCents: ((BigInt(cents) + BigInt(1)) / BigInt(2)).toString(),
    rule: promotional.length ? "explicit_unconditional_campaign" : "explicit_regular",
    evidence: chosen.filter((p) => p[field] === cents),
  };
}
export function provisionalPlan(records: ReviewRecord[]) {
  const rows = records.map((record) => {
    const view = reviewRecord(record),
      price = provisionalPrice(record.evidence as CatalogSourceItem);
    const reasons = [
      ...view.issues.map(() => "documentary_conflict"),
      ...(!price.eligible ? [price.reason] : []),
    ];
    const operationId = sourceUuid(PROVISIONAL_PURPOSE, record.source_id);
    const stock =
      10 +
      Number(
        BigInt(
          "0x" +
            createHash("sha256")
              .update(`${record.brand}|${record.commercial_code}|${record.source_id}`)
              .digest("hex")
              .slice(0, 8),
        ) % BigInt(6),
      );
    return {
      sourceId: record.source_id,
      productId: record.product_id,
      brand: view.brand,
      code: view.code,
      name: view.name,
      revision: view.revision,
      sourceHash: record.request_sha256,
      operationId,
      variantId: sourceUuid("provisional-variant", operationId),
      sku: `${PROVISIONAL_SKU_PREFIX}${view.brand.toUpperCase()}-${view.code}-${record.source_id.slice(0, 8).toUpperCase()}`,
      label: view.proposedLabel,
      stock,
      photo: view.photo,
      price,
      eligible: reasons.length === 0,
      reasons: [...new Set(reasons)],
      brandId: record.brand_id,
      categoryId: record.category_id,
      specifications: view.specifications,
    };
  });
  const byBrand = (["esika", "cyzone", "lbel"] as const).map((brand) => {
    const list = rows.filter((r) => r.brand === brand);
    return {
      brand,
      total: list.length,
      eligible: list.filter((r) => r.eligible).length,
      blocked: list.filter((r) => !r.eligible).length,
      missingPrice: list.filter((r) => !r.price.eligible && r.price.reason === "missing_price")
        .length,
      ambiguousOrConditionalPrice: list.filter(
        (r) => !r.price.eligible && r.price.reason !== "missing_price",
      ).length,
      documentaryConflicts: list.filter((r) => r.reasons.includes("documentary_conflict")).length,
      originalPhotos: list.filter((r) => r.photo).length,
      withoutOriginalPhoto: list.filter((r) => !r.photo).length,
      genericImagesRequired: list.filter((r) => r.eligible && !r.photo).length,
    };
  });
  return {
    purpose: PROVISIONAL_PURPOSE,
    version: 1,
    projectRef: "emdbwbiybqbotwdtlula",
    rules: {
      cost: "50%, centavo más cercano; empate hacia arriba",
      stock: "10 + SHA256(marca|código|ficha)[primeros 32 bits] módulo 6",
      prices:
        "Campaña individual/set explícita y no condicionada; si falta, precio regular explícito. Valores distintos bloquean",
    },
    byBrand,
    rows,
    sha256: digest(rows),
  };
}
