import "server-only";
import { z } from "zod";
import type { PoolClient } from "pg";
import { withClient, withTransaction, RepositoryError, type CatalogPool } from "./database.ts";
import { lockAdministrativeAuthorization, appendAdministratorAudit } from "./administration.ts";
import {
  photoRecordSchema,
  photoUrl,
  MAX_PRODUCT_PHOTOS,
  type PhotoRecord,
  type PhotoGallery,
} from "../schemas/product-photos.ts";
import { catalogIdSchema, imageReferenceSchema } from "../schemas/catalog.ts";
import { assertNoPendingCreation } from "./administration.ts";
import type { AdministratorPrincipal } from "../types/administration.ts";

const columns = `id,product_id AS "productId",object_key AS "objectKey",sha256,bytes,width,height,state,position,alt`;
const productRow = z.object({
  id: catalogIdSchema,
  status: z.enum(["draft", "published", "disabled"]),
  imageUrl: z.string().nullable(),
  imageAlt: z.string().nullable(),
});

export class ProductPhotoRepository {
  private readonly pool: CatalogPool;
  private readonly creationEnabled: boolean;
  constructor(pool: CatalogPool, creationEnabled = false) {
    this.pool = pool;
    this.creationEnabled = creationEnabled;
  }
  private async rows(client: PoolClient, productId: string) {
    const result = await client.query(
      `SELECT ${columns} FROM zuma.product_photos WHERE product_id=$1 ORDER BY position NULLS LAST,created_at,id`,
      [productId],
    );
    return result.rows.map((row) => photoRecordSchema.parse(row));
  }
  private async product(client: PoolClient, id: string, lock: boolean | "share" = false) {
    const result = await client.query(
      `SELECT id,status,primary_image_url AS "imageUrl",primary_image_alt AS "imageAlt" FROM zuma.products WHERE id=$1${lock === "share" ? " FOR SHARE" : lock ? " FOR UPDATE" : ""}`,
      [catalogIdSchema.parse(id)],
    );
    if (!result.rows[0]) {
      throw new RepositoryError("not_found");
    }
    return productRow.parse(result.rows[0]);
  }
  private async write<T>(
    id: string,
    actor: AdministratorPrincipal,
    work: (
      client: PoolClient,
      product: z.infer<typeof productRow>,
      rows: PhotoRecord[],
    ) => Promise<T>,
  ) {
    return withTransaction(this.pool, async (client) => {
      await lockAdministrativeAuthorization(client, actor);
      const product = await this.product(client, id, true);
      if (this.creationEnabled) {
        await assertNoPendingCreation(client, id);
      }
      return work(client, product, await this.rows(client, id));
    });
  }
  private async syncPrimary(client: PoolClient, id: string) {
    const rows = (await this.rows(client, id))
      .filter((row) => row.state === "attached")
      .sort((a, b) => a.position! - b.position!);
    await client.query(
      "UPDATE zuma.products SET primary_image_url=$2,primary_image_alt=$3 WHERE id=$1",
      [id, rows[0] ? photoUrl(rows[0].objectKey) : null, rows[0]?.alt ?? null],
    );
  }
  private audit(client: PoolClient, id: string, actor: AdministratorPrincipal) {
    return appendAdministratorAudit(client, actor.administratorId, {
      entity: "product",
      entityId: id,
      operation: "update",
      changedFields: ["primaryImage"],
    });
  }
  async list(id: string): Promise<PhotoGallery> {
    return withTransaction(this.pool, async (client) => {
      // Mantener la principal y su galería en la misma versión durante la lectura.
      const product = await this.product(client, id, "share");
      const rows = await this.rows(client, id);
      return {
        photos: rows.map((row) => ({
          id: row.id,
          state: row.state,
          position: row.position,
          alt: row.alt,
          url: photoUrl(row.objectKey),
        })),
        primaryImage: product.imageUrl
          ? imageReferenceSchema.parse({ url: product.imageUrl, alt: product.imageAlt })
          : null,
      };
    });
  }
  async find(productId: string, id: string) {
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        `SELECT ${columns} FROM zuma.product_photos WHERE product_id=$1 AND id=$2`,
        [catalogIdSchema.parse(productId), catalogIdSchema.parse(id)],
      );
      if (!result.rows[0]) {
        throw new RepositoryError("not_found");
      }
      return photoRecordSchema.parse(result.rows[0]);
    });
  }
  async reserve(row: PhotoRecord, actor: AdministratorPrincipal) {
    const record = photoRecordSchema.parse(row);
    return this.write(record.productId, actor, async (client, _product, rows) => {
      if (
        rows.length >= MAX_PRODUCT_PHOTOS ||
        record.state !== "pending" ||
        record.position !== null ||
        record.objectKey !== `products/${record.productId}/${record.id}.webp`
      ) {
        throw new RepositoryError("conflict");
      }
      await client.query(
        "INSERT INTO zuma.product_photos (id,product_id,administrator_id,object_key,sha256,bytes,width,height,alt) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [
          record.id,
          record.productId,
          actor.administratorId,
          record.objectKey,
          record.sha256,
          record.bytes,
          record.width,
          record.height,
          record.alt,
        ],
      );
    });
  }
  async attach(productId: string, id: string, actor: AdministratorPrincipal) {
    await this.write(productId, actor, async (client, _product, rows) => {
      const row = rows.find((item) => item.id === id);
      if (!row || row.state === "deleting") {
        throw new RepositoryError("invalid_reference");
      }
      if (row.state === "attached") {
        return;
      }
      const position = rows.filter((item) => item.state === "attached").length;
      await client.query(
        "UPDATE zuma.product_photos SET state='attached',position=$3,updated_at=now() WHERE product_id=$1 AND id=$2",
        [productId, id, position],
      );
      await this.syncPrimary(client, productId);
      await this.audit(client, productId, actor);
    });
  }
  async reorder(productId: string, ids: string[], actor: AdministratorPrincipal) {
    await this.write(productId, actor, async (client, _product, rows) => {
      const attached = rows.filter((item) => item.state === "attached");
      if (
        ids.length !== attached.length ||
        new Set(ids).size !== ids.length ||
        ids.some((id) => !attached.some((item) => item.id === id))
      ) {
        throw new RepositoryError("conflict");
      }
      if (!attached.length) {
        return;
      }
      for (const [position, id] of ids.entries()) {
        await client.query(
          "UPDATE zuma.product_photos SET position=$3,updated_at=now() WHERE product_id=$1 AND id=$2",
          [productId, id, position],
        );
      }
      await this.syncPrimary(client, productId);
      await this.audit(client, productId, actor);
    });
  }
  async markDeleting(productId: string, id: string, actor: AdministratorPrincipal) {
    await this.write(productId, actor, async (client, product, rows) => {
      const row = rows.find((item) => item.id === id);
      if (!row) {
        throw new RepositoryError("not_found");
      }
      if (row.state === "deleting") {
        return;
      }
      const remaining = rows.filter((item) => item.state === "attached" && item.id !== id);
      if (row.state === "attached" && !remaining.length && product.status === "published") {
        throw new RepositoryError("publication_invalid");
      }
      await client.query(
        "UPDATE zuma.product_photos SET state='deleting',position=NULL,updated_at=now() WHERE product_id=$1 AND id=$2",
        [productId, id],
      );
      if (row.state === "attached") {
        for (const [position, item] of remaining.entries()) {
          await client.query(
            "UPDATE zuma.product_photos SET position=$3 WHERE product_id=$1 AND id=$2",
            [productId, item.id, position],
          );
        }
        await this.syncPrimary(client, productId);
        await this.audit(client, productId, actor);
      }
    });
  }
  async finishDelete(productId: string, id: string, actor: AdministratorPrincipal) {
    await this.write(productId, actor, async (client, _product, rows) => {
      if (rows.some((row) => row.id === id && row.state !== "deleting")) {
        throw new RepositoryError("conflict");
      }
      await client.query(
        "DELETE FROM zuma.product_photos WHERE product_id=$1 AND id=$2 AND state='deleting'",
        [productId, id],
      );
    });
  }
  async publicGallery(productId: string) {
    return withClient(this.pool, async (client) => {
      const result = await client.query(
        "SELECT f.object_key AS key,f.alt FROM zuma.product_photos f JOIN zuma.products p ON p.id=f.product_id WHERE f.product_id=$1 AND f.state='attached' AND p.status='published' ORDER BY f.position",
        [catalogIdSchema.parse(productId)],
      );
      return result.rows.map((row) =>
        imageReferenceSchema.parse({ url: photoUrl(row.key), alt: row.alt }),
      );
    });
  }
}
