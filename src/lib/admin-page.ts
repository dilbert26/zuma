import "server-only";
import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import {
  administrationAccess,
  administrationEnabled,
  getAdministrationRuntime,
} from "./administration-runtime";
import { AdministrationAccessError, requireAdministrator } from "../services/auth/authorization";

export async function adminPageContext() {
  await connection();
  if (!administrationEnabled()) {
    notFound();
  }
  const incoming = new Headers(await headers());
  if (!incoming.has("cookie")) {
    redirect("/admin/login");
  }
  try {
    const runtime = await getAdministrationRuntime();
    const principal = await requireAdministrator(administrationAccess(runtime, incoming));
    return { runtime, principal };
  } catch (error) {
    if (error instanceof AdministrationAccessError && error.code !== "authentication_unavailable") {
      redirect("/admin/login?estado=sesion");
    }
    throw new Error("Administración no disponible. Revisa la configuración local de desarrollo");
  }
}
