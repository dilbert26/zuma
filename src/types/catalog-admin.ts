import type { z } from "zod";
import type { brandSchema, categorySchema, productSchema, variantSchema } from "../schemas/catalog";
export type Brand = z.infer<typeof brandSchema>;
export type Category = z.infer<typeof categorySchema>;
/** Proyección privada exclusiva del formulario autorizado, sin relaciones ni datos de autenticación. */
export type AdministrativeProductFormData = z.infer<typeof productSchema> & {
  variants: Omit<z.infer<typeof variantSchema>, "productId">[];
};
