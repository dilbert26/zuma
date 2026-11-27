import type { MetadataRoute } from "next";
import { publicShopOrigin, shopEnabled } from "../config/shop";
export default function robots(): MetadataRoute.Robots {
  const published =
    shopEnabled() &&
    process.env.ZUMA_ENVIRONMENT === "production" &&
    process.env.ZUMA_SEARCH_INDEXING === "true";
  return {
    ...(published && publicShopOrigin()
      ? { sitemap: new URL("/sitemap.xml", publicShopOrigin()).href }
      : {}),
    rules: {
      userAgent: "*",
      ...(published
        ? {
            allow: "/",
            disallow: [
              "/admin",
              "/api",
              "/carrito",
              "/checkout",
              "/pedido",
              "/desarrollo",
              "/solicitud",
            ],
          }
        : { disallow: "/" }),
    },
  };
}
