import "server-only";
import { createHash } from "node:crypto";
import { requireAdministrator, requireFreshAdministrator } from "../auth/authorization.ts";
import { CreationError } from "./creation-error.ts";
import { normalizePhoto, PhotoError } from "./photo-content.ts";
import { creationRequestSchema } from "../../schemas/product-creation.ts";
import { catalogIdSchema } from "../../schemas/catalog.ts";
import { creationStatus, type CreationStore } from "../../repositories/product-creation.ts";
import type { ProductStorage } from "../../lib/product-storage.ts";
import type { AdministrationAccess } from "../../types/administration.ts";
import type { PhotoRecord } from "../../schemas/product-photos.ts";
import { productPhotoUploadLimit } from "../../config/photo-limits.ts";

export class ProductCreation {
  private readonly repository: CreationStore;
  private readonly storage: () => Promise<ProductStorage>;
  constructor(repository: CreationStore, storage: () => Promise<ProductStorage>) {
    this.repository = repository;
    this.storage = storage;
  }
  async start(access: AdministrationAccess, value: unknown) {
    const actor = await requireFreshAdministrator(access),
      request = creationRequestSchema.parse(value);
    if (request.photos.some((photo) => photo.bytes > productPhotoUploadLimit())) {
      throw new PhotoError("too_large");
    }
    // No abrir una operación con archivos si Storage aún no está configurado.
    if (request.photos.length) {
      await this.storage();
    }
    return this.repository.run(request.operationId, actor, async (ctx) =>
      creationStatus(await ctx.start(request)),
    );
  }
  async status(access: AdministrationAccess, identifier: string) {
    const actor = await requireAdministrator(access);
    return this.repository.run(catalogIdSchema.parse(identifier), actor, async (ctx) => {
      const op = await ctx.get();
      return {
        status: creationStatus(op),
        request: op.state === "pending" ? await ctx.request(op) : null,
      };
    });
  }
  async upload(
    access: AdministrationAccess,
    identifier: string,
    photoId: string,
    bytes: Buffer,
    mime: string,
  ) {
    const actor = await requireFreshAdministrator(access),
      id = catalogIdSchema.parse(identifier),
      fileId = catalogIdSchema.parse(photoId);
    const op = await this.repository.run(id, actor, (ctx) => ctx.get());
    const expected = op.photos.find((p) => p.id === fileId);
    if (
      !expected ||
      expected.mime !== mime ||
      expected.bytes !== bytes.length ||
      createHash("sha256").update(bytes).digest("hex") !== expected.sha256
    ) {
      throw new CreationError("conflict");
    }
    if (op.state === "completed") {
      return creationStatus(op);
    }
    const image = await normalizePhoto(bytes, mime);
    const row: PhotoRecord = {
      id: fileId,
      productId: op.productId,
      objectKey: `products/${op.productId}/${fileId}.webp`,
      sha256: image.sha256,
      bytes: image.bytes,
      width: image.width,
      height: image.height,
      alt: expected.alt,
      state: "pending",
      position: null,
    };
    try {
      // Esta confirmación precede al I/O remoto: la fila pending es durable.
      const reserved = await this.repository.run(id, actor, async (ctx) => {
        const current = await ctx.get();
        if (current.state === "completed") {
          return { current, token: null };
        }
        await ctx.reserve(current, row);
        return { current, token: await ctx.claimTransfer() };
      });
      const token = reserved.token;
      if (token === null) {
        return creationStatus(reserved.current);
      }
      // No se retiene cliente, transacción ni bloqueo SQL durante el I/O.
      // Ante fallo no se libera una reserva potencialmente incierta. Tras su
      // vencimiento se recupera con otro token y los mismos bytes/ruta.
      const storage = await this.storage();
      const checked = async <T>(work: () => Promise<T>) => {
        await this.repository.run(id, actor, (ctx) => ctx.assertTransfer(token));
        const result = await work();
        await this.repository.run(id, actor, (ctx) => ctx.assertTransfer(token));
        return result;
      };
      if (!(await checked(() => storage.verifyIfPresent(row.objectKey, row.sha256, row.bytes)))) {
        try {
          await checked(() => storage.upload(row.objectKey, image.data));
        } catch {
          await checked(() => storage.verify(row.objectKey, row.sha256, row.bytes));
        }
      }
      await checked(() => storage.verify(row.objectKey, row.sha256, row.bytes));
      return await this.repository.run(id, actor, async (ctx) => {
        await ctx.releaseTransfer(token);
        return creationStatus(await ctx.get());
      });
    } finally {
      image.data.fill(0);
    }
  }
  async finish(access: AdministrationAccess, identifier: string) {
    const actor = await requireFreshAdministrator(access),
      id = catalogIdSchema.parse(identifier);
    const before = await this.repository.run(id, actor, async (ctx) => {
      const op = await ctx.get();
      if (op.transferToken !== null) {
        throw new CreationError("busy");
      }
      return { op, photos: await ctx.photos(op.productId) };
    });
    if (before.op.state === "completed") {
      return creationStatus(before.op);
    }
    if (
      before.photos.length !== before.op.photos.length ||
      before.op.photos.some((p) => !before.photos.some((r) => r.id === p.id))
    ) {
      throw new CreationError("incomplete");
    }
    if (before.photos.length) {
      const storage = await this.storage();
      for (const row of before.photos) {
        await storage.verify(row.objectKey, row.sha256, row.bytes);
      }
    }
    // No hay red en esta transacción. Relee metadatos antes de publicar.
    return this.repository.run(id, actor, async (ctx) =>
      creationStatus(await ctx.finish(await ctx.get(), before.photos)),
    );
  }
}
