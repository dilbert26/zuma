import type { MetadataRoute } from "next";
import { connection } from "next/server";
import { shopEnabled, publicShopOrigin } from "../config/shop";
import { shopRuntime } from "../lib/shop";
export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  if (
    !shopEnabled() ||
    process.env.ZUMA_SEARCH_INDEXING !== "true" ||
    process.env.ZUMA_ENVIRONMENT !== "production"
  ) {
    return [];
  }
  await connection();
  const origin = publicShopOrigin();
  if (!origin) {
    throw new Error("Origen público pendiente");
  }
  const { commerce } = await shopRuntime(),
    [products, policies] = await Promise.all([commerce.sitemapProducts(), commerce.policies()]);
  return [
    "/",
    "/catalogo",
    ...policies.filter((p) => p.versionId).map((p) => "/politicas/" + p.slug),
    ...products.map((p) => "/producto/" + p.slug),
  ].map((path) => ({ url: new URL(path, origin).href }));
}
