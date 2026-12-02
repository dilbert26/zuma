import "server-only";
import { notFound } from "next/navigation";
import { adminPageContext } from "./admin-page";
import { CommerceRepository } from "../repositories/commerce";

export async function adminCommerceContext() {
  const context = await adminPageContext();
  if (!context.runtime.commerceEnabled) {
    notFound();
  }
  return {
    ...context,
    commerce: new CommerceRepository(
      context.runtime.pool,
      context.runtime.controlsEnabled,
      !!context.runtime.notifications &&
        context.runtime.recoveryEnabled &&
        !context.runtime.mailUnavailable,
    ),
  };
}
