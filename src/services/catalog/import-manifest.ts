import { createHash } from "node:crypto";
import { catalogSourceItemSchema, type CatalogSourceItem } from "../../schemas/catalog-import.ts";

export function canonical(value: unknown): string {
  if (
    value === undefined ||
    typeof value === "bigint" ||
    typeof value === "function" ||
    typeof value === "symbol" ||
    (typeof value === "number" && !Number.isFinite(value))
  ) {
    throw new Error("Valor no canónico");
  }
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonical).join(",") + "]";
  }
  const object = value as Record<string, unknown>;
  return (
    "{" +
    Object.keys(object)
      .sort()
      .map((key) => JSON.stringify(key) + ":" + canonical(object[key]))
      .join(",") +
    "}"
  );
}
export function digest(value: unknown) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
export function sourceIdentity(item: CatalogSourceItem) {
  return digest([
    item.brand,
    item.code,
    item.specifications.presentation,
    item.specifications.variant,
  ]);
}
export function sourceUuid(scope: string, identity: string) {
  const bytes = createHash("sha256")
    .update(scope + ":" + identity)
    .digest()
    .subarray(0, 16);
  // UUIDv8: identificador determinista SHA-256 propio, no un UUIDv5/SHA-1.
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const h = bytes.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
/** Completa únicamente ausencias a partir de otra aparición del MISMO código.
 * Dos valores conocidos distintos nunca se normalizan ni se eligen por mayoría. */
export function enrichObservedFacts(values: unknown[]) {
  const items = values.map((v) => catalogSourceItemSchema.parse(v));
  const groups = new Map<string, CatalogSourceItem[]>();
  for (const item of items) {
    const key = item.brand + ":" + item.code;
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  for (const group of groups.values()) {
    if (
      new Set(group.map((i) => i.name)).size !== 1 ||
      new Set(group.map((i) => i.category)).size !== 1
    ) {
      continue;
    }
    for (const field of [
      "netContent",
      "pieces",
      "dimensions",
      "presentation",
      "variant",
      "family",
      "subcategory",
      "material",
    ] as const) {
      const observed = [
        ...new Map(
          group
            .filter((i) => i.specifications[field] !== null)
            .map((i) => [canonical(i.specifications[field]), i.specifications[field]]),
        ).values(),
      ];
      if (observed.length === 1) {
        for (const item of group) {
          if (item.specifications[field] === null) {
            Object.assign(item.specifications, { [field]: observed[0] });
          }
        }
      }
    }
  }
  return items;
}
/** No elige una promoción ni modifica los precios comerciales de Zuma. */
export function prepareSourceItems(values: unknown[]) {
  const unique = new Map<string, CatalogSourceItem>();
  let duplicates = 0;
  const conflicts: string[] = [];
  for (const raw of enrichObservedFacts(values)) {
    const item = catalogSourceItemSchema.parse(raw),
      key = sourceIdentity(item),
      existing = unique.get(key);
    if (!existing) {
      unique.set(key, item);
      continue;
    }
    duplicates++;
    const facts = (v: CatalogSourceItem) => ({
      brand: v.brand,
      code: v.code,
      name: v.name,
      category: v.category,
      description: v.description,
      specifications: v.specifications,
    });
    if (
      canonical(facts(existing)) !== canonical(facts(item)) ||
      (existing.photo && item.photo && canonical(existing.photo) !== canonical(item.photo))
    ) {
      if (!conflicts.includes(key)) {
        conflicts.push(key);
      }
      existing.review = {
        ...existing.review,
        state: "conflict",
        notes: "Datos contradictorios entre apariciones; revisión necesaria",
      };
    } else if (item.review.state !== "verified" && existing.review.state === "verified") {
      existing.review = item.review;
      existing.confidence = item.confidence;
    }
    if (!existing.photo && item.photo) {
      existing.photo = item.photo;
    }
    for (const field of ["sources", "prices"] as const) {
      const merged = [...existing[field], ...item[field]];
      const dedup = [...new Map(merged.map((entry) => [digest(entry), entry])).values()];
      // Zod comprueba nuevamente límites, relaciones y tipos tras consolidar.
      Object.assign(existing, { [field]: dedup });
    }
    catalogSourceItemSchema.parse(existing);
  }
  const items = [...unique.values()];
  return {
    items,
    duplicates,
    conflicts,
    eligible: items.filter((i) => i.review.state === "verified" && i.confidence === "high"),
  };
}
