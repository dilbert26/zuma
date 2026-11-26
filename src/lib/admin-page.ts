import "server-only";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import {
  administrationAccess,
  developmentAdminEnabled,
  getDevelopmentAdmin,
} from "./development-admin";
import { AdministrationAccessError, requireAdministrator } from "../services/auth/authorization";

export async function adminPageContext() {
  await connection();
  if (!developmentAdminEnabled()) {
    notFound();
  }
  const incoming = new Headers(await headers());
  if (!incoming.has("cookie")) {
    redirect("/admin/login");
  }
  try {
    const runtime = await getDevelopmentAdmin();
    const principal = await requireAdministrator(administrationAccess(runtime, incoming));
    return { runtime, principal };
  } catch (error) {
    if (error instanceof AdministrationAccessError && error.code !== "authentication_unavailable") {
      redirect("/admin/login?estado=sesion");
    }
    throw new Error("Administración no disponible. Revisa la configuración local de desarrollo");
  }
}
