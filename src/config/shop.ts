/** Opt-in explícito; el modo comercial nunca recurre a los datos de demostración. */
export function shopEnabled(environment = process.env) {
  return environment.ZUMA_SHOP_ENABLED === "true";
}
export function publicShopOrigin(environment = process.env) {
  if (environment.ZUMA_ENVIRONMENT !== "production") {
    return undefined;
  }
  const value = environment.ZUMA_PRODUCTION_ORIGIN;
  if (!value) {
    return undefined;
  }
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.origin !== value ||
    url.username ||
    url.password ||
    url.hostname === "localhost" ||
    url.hostname.endsWith(".localhost") ||
    url.hostname.endsWith(".local") ||
    url.hostname.includes(":") ||
    /^[0-9.]+$/.test(url.hostname)
  ) {
    throw new Error("Origen público no válido");
  }
  return url;
}
