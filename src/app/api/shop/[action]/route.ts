import { shopRuntime } from "../../../../lib/shop";
import { assertSameOrigin, readAdminJson, safeJson } from "../../../../services/auth/http";
import { commerceResponse, rateSubject } from "../../../../services/commerce/http";
import { receiptRequestSchema } from "../../../../schemas/commerce";
export const maxDuration = 60;
export async function POST(request: Request, { params }: { params: Promise<{ action: string }> }) {
  try {
    const { action } = await params;
    if (
      !["cart", "quote", "checkout", "receipt", "accept-revision", "privacy-request"].includes(
        action,
      )
    ) {
      return safeJson({ error: "Ruta no disponible" }, 404);
    }
    const runtime = await shopRuntime();
    assertSameOrigin(request, runtime.origin);
    const value = await readAdminJson(request, 32768);
    await runtime.commerce.rateLimit(
      rateSubject(
        request,
        (process.env.ZUMA_ENVIRONMENT === "production"
          ? process.env.ZUMA_PRODUCTION_AUTH_SECRET
          : process.env.ZUMA_DEV_AUTH_SECRET) ?? "",
      ),
      ["accept-revision", "privacy-request"].includes(action)
        ? "checkout"
        : action === "cart"
          ? "quote"
          : (action as "quote" | "checkout" | "receipt"),
    );
    if (action === "cart") {
      return safeJson(await runtime.commerce.cart(value));
    }
    if (action === "quote") {
      return safeJson(await runtime.commerce.quote(value));
    }
    if (action === "checkout") {
      const receipt = await runtime.commerce.checkout(value);
      await runtime.notifications?.notify(receipt.id);
      return safeJson(receipt, 201);
    }
    if (action === "accept-revision") {
      return safeJson(await runtime.commerce.customerAcceptRevision(value));
    }
    if (action === "privacy-request") {
      await runtime.commerce.requestPrivacy(value);
      return safeJson({ success: true });
    }
    const input = receiptRequestSchema.parse(value);
    return safeJson(await runtime.commerce.receipt(input.operationId, input.receiptKey));
  } catch (error) {
    return commerceResponse(error);
  }
}
