import "server-only";
import { shopEnabled } from "../config/shop.ts";
import { CommerceRepository, CommerceError } from "../repositories/commerce.ts";
import { getAdministrationRuntime, administrationAccess } from "./administration-runtime.ts";

export async function shopRuntime() {
  if (!shopEnabled()) {
    throw new CommerceError("unavailable");
  }
  return commerceRuntime();
}
export async function commerceRuntime() {
  const runtime = await getAdministrationRuntime();
  if (!runtime.commerceEnabled) {
    throw new CommerceError("unavailable");
  }
  return {
    ...runtime,
    commerce: new CommerceRepository(
      runtime.pool,
      runtime.controlsEnabled,
      !!runtime.notifications && runtime.recoveryEnabled && !runtime.mailUnavailable,
    ),
    access: (headers: Headers) => administrationAccess(runtime, headers),
  };
}
