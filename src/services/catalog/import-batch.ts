import "server-only";
import { createHash } from "node:crypto";
import type { CatalogSourceItem } from "../../schemas/catalog-import.ts";
import { catalogSourceItemSchema } from "../../schemas/catalog-import.ts";
import type { ProductStorage } from "../../lib/product-storage.ts";
import {
  CatalogImportError,
  type ImportStore,
  type ImportPhoto,
} from "../../repositories/catalog-import.ts";

/** Ninguna transacción permanece abierta durante el tráfico de Storage.
 * Un resultado incierto queda preparado para inspección y reanudación explícita;
 * nunca se borra un objeto o producto para disimular un fallo. */
export async function importSourceItem(
  store: ImportStore,
  storage: ProductStorage,
  raw: CatalogSourceItem,
  photo: ImportPhoto | null,
) {
  const item = catalogSourceItemSchema.parse(raw);
  if (
    item.review.state !== "verified" ||
    item.confidence !== "high" ||
    Boolean(item.photo) !== Boolean(photo)
  ) {
    throw new CatalogImportError("integrity_failed");
  }
  if (
    photo &&
    (photo.sha256 !== item.photo!.sha256 ||
      photo.bytes !== photo.data.length ||
      photo.sha256 !== createHash("sha256").update(photo.data).digest("hex"))
  ) {
    throw new CatalogImportError("integrity_failed");
  }
  const claim = await store.claim(item, photo);
  if (claim.complete) {
    if (photo) {
      await storage.verify(claim.key!, photo.sha256, photo.bytes);
    }
    return { created: claim.created ?? false, photo: Boolean(photo) };
  }
  if (photo) {
    if (!(await storage.verifyIfPresent(claim.key!, photo.sha256, photo.bytes))) {
      await storage.upload(claim.key!, photo.data);
    }
    await storage.verify(claim.key!, photo.sha256, photo.bytes);
  }
  await store.complete(item, claim);
  return { created: true, photo: Boolean(photo) };
}
