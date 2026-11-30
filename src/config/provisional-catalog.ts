export const PROVISIONAL_SKU_PREFIX = "ZUMA-TEST-";
export const PROVISIONAL_LABEL = "DATOS PROVISIONALES DE PRUEBA";
export const PROVISIONAL_PURPOSE = "zuma-development-c18-2026-test-v1";
export const PROVISIONAL_PLACEHOLDER_KEY =
  "products/f13bbc23-2f5a-89b3-a9a5-efae81fb4564/ce366e24-794c-848f-94a8-5bb302bfdd63.webp";

export function isProvisionalSku(value: string) {
  return value.startsWith(PROVISIONAL_SKU_PREFIX);
}
export function provisionalCatalogEnabled(environment = process.env) {
  return (
    environment.ZUMA_ENVIRONMENT === "development" &&
    environment.NODE_ENV === "development" &&
    environment.ZUMA_DEV_PROJECT_REF === "emdbwbiybqbotwdtlula" &&
    !environment.VERCEL
  );
}
/** No depende de tablas exclusivas de desarrollo, ausentes en producción. */
export function provisionalProductRestriction(alias = "p") {
  if (!["p", "products"].includes(alias)) {
    throw new Error("Identificador interno no permitido");
  }
  return provisionalCatalogEnabled()
    ? ""
    : ` AND NOT EXISTS(SELECT 1 FROM zuma.product_variants provisional WHERE provisional.product_id=${alias}.id AND provisional.sku LIKE 'ZUMA-TEST-%')`;
}
