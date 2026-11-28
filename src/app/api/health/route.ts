import { safeJson } from "../../../services/auth/http";
import { shopRuntime } from "../../../lib/shop";
import { shopEnabled } from "../../../config/shop";
export const maxDuration = 30;
/** Sin credenciales, identificadores del proyecto ni errores del controlador. */
export async function GET() {
  if (!shopEnabled()) {
    return safeJson({ status: "demonstration" });
  }
  try {
    await shopRuntime();
    return safeJson({ status: "ready" });
  } catch {
    return safeJson({ status: "unavailable" }, 503);
  }
}
