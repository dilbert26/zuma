import { commerceRuntime } from "../../../../../lib/shop";
import { assertSameOrigin, readAdminJson, safeJson } from "../../../../../services/auth/http";
import { requireFreshAdministrator } from "../../../../../services/auth/authorization";
import { commerceResponse } from "../../../../../services/commerce/http";
import { PromotionRepository } from "../../../../../repositories/promotions";
import { z } from "zod";
export const maxDuration = 60;
export async function POST(request: Request, { params }: { params: Promise<{ action: string }> }) {
  try {
    const runtime = await commerceRuntime();
    assertSameOrigin(request, runtime.origin);
    const access = runtime.access(request.headers);
    await requireFreshAdministrator(access);
    const { action } = await params,
      value = await readAdminJson(request, 40000);
    if (action === "operation-status") {
      return safeJson(await runtime.commerce.operationStatus(access, value));
    }
    if (action === "notification-retry") {
      const input = z.strictObject({ orderId: z.uuid() }).parse(value);
      return safeJson({
        outcome: runtime.notifications
          ? await runtime.notifications.notify(input.orderId)
          : "unavailable",
      });
    } else if (action === "promotion" && runtime.controlsEnabled) {
      await new PromotionRepository(runtime.pool).save(access, value);
    } else if (action === "order-revision") {
      return safeJson(await runtime.commerce.reviseOrder(access, value));
    } else if (action === "revision-acceptance") {
      await runtime.commerce.acceptRevision(access, value);
    } else if (action === "privacy-resolution") {
      await runtime.commerce.resolvePrivacy(access, value);
    } else if (action === "privacy-recording") {
      await runtime.commerce.recordAdministrativePrivacy(access, value);
    } else if (action === "inventory") {
      await runtime.commerce.adjustInventory(access, value);
    } else if (action === "order") {
      await runtime.commerce.orderAction(access, value);
    } else if (action === "payment-confirmation") {
      await runtime.commerce.confirmPayment(access, value);
    } else if (action === "fulfillment") {
      await runtime.commerce.fulfillmentAction(access, value);
    } else if (["configuration", "delivery", "payment", "policy", "seller"].includes(action)) {
      await runtime.commerce.saveSettings(
        access,
        action as "configuration" | "delivery" | "payment" | "policy" | "seller",
        value,
      );
    } else {
      return safeJson({ error: "Ruta no disponible" }, 404);
    }
    return safeJson({ success: true });
  } catch (error) {
    return commerceResponse(error);
  }
}
