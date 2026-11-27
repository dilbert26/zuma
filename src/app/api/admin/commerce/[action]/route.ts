import { commerceRuntime } from "../../../../../lib/shop";
import { assertSameOrigin, readAdminJson, safeJson } from "../../../../../services/auth/http";
import { requireFreshAdministrator } from "../../../../../services/auth/authorization";
import { commerceResponse } from "../../../../../services/commerce/http";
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
    if (action === "inventory") {
      await runtime.commerce.adjustInventory(access, value);
    } else if (action === "order") {
      await runtime.commerce.orderAction(access, value);
    } else if (action === "payment-confirmation") {
      await runtime.commerce.confirmPayment(access, value);
    } else if (["configuration", "delivery", "payment", "policy"].includes(action)) {
      await runtime.commerce.saveSettings(
        access,
        action as "configuration" | "delivery" | "payment" | "policy",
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
