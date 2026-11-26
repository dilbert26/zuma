import "server-only";
import { randomUUID } from "node:crypto";
import { requireAdministrator, requireFreshAdministrator } from "../auth/authorization.ts";
import { normalizePhoto, PhotoError } from "./photo-content.ts";
import { catalogIdSchema, imageReferenceSchema } from "../../schemas/catalog.ts";
import { photoOrderSchema, type PhotoRecord } from "../../schemas/product-photos.ts";
import type { ProductPhotoRepository } from "../../repositories/product-photos.ts";
import type { ProductStorage } from "../../lib/product-storage.ts";
import type { AdministrationAccess } from "../../types/administration.ts";

export type PhotoRepository = Pick<
  ProductPhotoRepository,
  "reserve" | "find" | "list" | "attach" | "reorder" | "markDeleting" | "finishDelete"
>;
export class ProductPhotos {
  private readonly repository: PhotoRepository;
  private readonly storage: ProductStorage;
  constructor(repository: PhotoRepository, storage: ProductStorage) {
    this.repository = repository;
    this.storage = storage;
  }
  async list(access: AdministrationAccess, productId: string) {
    await requireAdministrator(access);
    return this.repository.list(catalogIdSchema.parse(productId));
  }
  async upload(
    access: AdministrationAccess,
    productId: string,
    bytes: Buffer,
    mime: string,
    alt: string,
  ) {
    const actor = await requireFreshAdministrator(access);
    const parent = catalogIdSchema.parse(productId),
      label = imageReferenceSchema.shape.alt.parse(alt);
    const image = await normalizePhoto(bytes, mime);
    const id = randomUUID();
    const record: PhotoRecord = {
      id,
      productId: parent,
      objectKey: `products/${parent}/${id}.webp`,
      sha256: image.sha256,
      bytes: image.bytes,
      width: image.width,
      height: image.height,
      state: "pending",
      position: null,
      alt: label,
    };
    // Registro previo durable. Nunca borrar automáticamente ante COMMIT/red inciertos.
    await this.repository.reserve(record, actor);
    await this.storage.upload(record.objectKey, image.data);
    await this.storage.verify(record.objectKey, record.sha256, record.bytes);
    await this.repository.attach(parent, id, actor);
    return this.repository.list(parent);
  }
  async recover(access: AdministrationAccess, productId: string, id: string) {
    const actor = await requireFreshAdministrator(access);
    const row = await this.repository.find(
      catalogIdSchema.parse(productId),
      catalogIdSchema.parse(id),
    );
    if (row.state === "deleting") {
      throw new PhotoError("storage_failed");
    }
    await this.storage.verify(row.objectKey, row.sha256, row.bytes);
    await this.repository.attach(productId, id, actor);
    return this.repository.list(productId);
  }
  async reorder(access: AdministrationAccess, productId: string, value: unknown) {
    const actor = await requireFreshAdministrator(access);
    await this.repository.reorder(
      catalogIdSchema.parse(productId),
      photoOrderSchema.parse(value).ids,
      actor,
    );
    return this.repository.list(productId);
  }
  async remove(access: AdministrationAccess, productId: string, id: string) {
    const actor = await requireFreshAdministrator(access);
    const row = await this.repository.find(
      catalogIdSchema.parse(productId),
      catalogIdSchema.parse(id),
    );
    // Primero retirar referencias en una transacción; solo después borrar el objeto.
    await this.repository.markDeleting(productId, id, actor);
    await this.storage.remove(row.objectKey);
    await this.repository.finishDelete(productId, id, actor);
    return this.repository.list(productId);
  }
}
