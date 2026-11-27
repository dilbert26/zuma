import type { PricingCampaign, PromotionSnapshot } from "../../schemas/promotions.ts";

/** Una oferta por línea, con unidades elegibles limitadas; nunca acumula descuentos. */
export function applyPromotions<
  T extends { variantId: string; unitCents: string; quantity: number },
>(
  lines: T[],
  products: ReadonlyMap<string, string>,
  campaigns: PricingCampaign[],
  now: Date,
): (T & { totalCents: string; discountCents: string; promotion: PromotionSnapshot | null })[] {
  if (!Number.isFinite(+now)) {
    throw new Error("pricing_time_invalid");
  }
  const used = new Map<string, number>();
  return [...lines]
    .sort((a, b) => a.variantId.localeCompare(b.variantId))
    .map((line) => {
      const regular = BigInt(line.unitCents);
      if (
        regular <= BigInt(0) ||
        !Number.isInteger(line.quantity) ||
        line.quantity < 1 ||
        line.quantity > 99
      ) {
        throw new Error("pricing_input_invalid");
      }
      let discount = BigInt(0),
        eligibleUnits = 0,
        best: PricingCampaign | undefined;
      for (const campaign of [...campaigns].sort((a, b) => a.id.localeCompare(b.id))) {
        const consumed = used.get(campaign.id) ?? 0;
        if (
          !campaign.isActive ||
          +now < +campaign.startsAt ||
          +now >= +campaign.endsAt ||
          !Number.isFinite(+campaign.startsAt) ||
          !Number.isFinite(+campaign.endsAt) ||
          (!campaign.variantIds.includes(line.variantId) &&
            !campaign.productIds.includes(products.get(line.variantId) ?? ""))
        ) {
          continue;
        }
        const amount = BigInt(campaign.value);
        if (amount <= BigInt(0) || (campaign.kind === "percentage" && amount > BigInt(99))) {
          throw new Error("pricing_campaign_invalid");
        }
        // Descuento porcentual redondeado hacia abajo por unidad: nunca cobra fracciones.
        const candidate =
          campaign.kind === "special" ? amount : regular - (regular * amount) / BigInt(100);
        const units = Math.max(
          0,
          Math.min(
            line.quantity,
            campaign.perOrderLimit - consumed,
            campaign.unitLimit - campaign.unitsConsumed - consumed,
          ),
        );
        const saving = (regular - candidate) * BigInt(units);
        if (candidate > BigInt(0) && saving > discount) {
          discount = saving;
          eligibleUnits = units;
          best = campaign;
        }
      }
      if (best) {
        used.set(best.id, (used.get(best.id) ?? 0) + eligibleUnits);
      }
      return {
        ...line,
        unitCents: regular.toString(),
        discountCents: discount.toString(),
        totalCents: (regular * BigInt(line.quantity) - discount).toString(),
        promotion: best
          ? {
              id: best.id,
              version: best.version,
              name: best.name,
              regularCents: regular.toString(),
              units: eligibleUnits,
            }
          : null,
      };
    });
}
