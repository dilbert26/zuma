import "server-only";
import { MAX_PHOTO_BYTES } from "../schemas/product-photos.ts";
/** Por debajo de 4,5 MB de Vercel; no depende de ampliar cuotas ni activar betas. */
export function productPhotoUploadLimit(environment = process.env) {
  return environment.NODE_ENV === "production" ? 4_000_000 : MAX_PHOTO_BYTES;
}
