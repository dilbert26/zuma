import type { MetadataRoute } from "next";
export default function robots(): MetadataRoute.Robots {
  const published =
    process.env.ZUMA_ENVIRONMENT === "production" && process.env.ZUMA_SEARCH_INDEXING === "true";
  return {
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
