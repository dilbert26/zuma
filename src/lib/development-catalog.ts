import "server-only";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { developmentAdminEnabled, getDevelopmentAdmin } from "./development-admin";
export async function developmentCatalog() {
  await connection();
  if (!developmentAdminEnabled()) {
    notFound();
  }
  return (await getDevelopmentAdmin()).catalog;
}
