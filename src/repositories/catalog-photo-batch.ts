import "server-only";
import type { PoolClient } from "pg";
import type { CatalogSourceItem } from "../schemas/catalog-import.ts";
import { withTransaction, type CatalogPool } from "./database.ts";
import { CatalogImportError, type ImportPhoto } from "./catalog-import.ts";
import { digest, sourceIdentity, sourceUuid } from "../services/catalog/import-manifest.ts";
import type {
  SupplementalPhotoStore,
  SupplementalClaim,
} from "../services/catalog/supplement-photos.ts";
import { photoUrl } from "../schemas/product-photos.ts";
import { PROVISIONAL_PLACEHOLDER_KEY, PROVISIONAL_PURPOSE } from "../config/provisional-catalog.ts";

/** Herramienta privada de lote autorizada. No representa una sesión web.
 * El vínculo documental original es inmutable; la galería es la asociación vigente. */
export class CatalogPhotoBatchRepository implements SupplementalPhotoStore {
  private readonly pool: CatalogPool;
  private readonly operatorId: string;
  private readonly batchId: string;
  private readonly destination: (client: PoolClient) => Promise<void>;
  private readonly provisionalMissing: boolean;
  constructor(
    pool: CatalogPool,
    operatorId: string,
    batchId: string,
    destination: (client: PoolClient) => Promise<void>,
    provisionalMissing = false,
  ) {
    this.pool = pool;
    this.operatorId = operatorId;
    this.batchId = batchId;
    this.destination = destination;
    this.provisionalMissing = provisionalMissing;
  }
  private async write<T>(
    item: CatalogSourceItem,
    photo: ImportPhoto,
    work: (
      client: PoolClient,
      claim: SupplementalClaim,
      rows: Record<string, unknown>[],
    ) => Promise<T>,
  ) {
    const identity = sourceIdentity(item),
      productId = sourceUuid("product", identity),
      photoId = sourceUuid("photo", identity + ":" + photo.sha256),
      key = `products/${productId}/${photoId}.webp`;
    return withTransaction(this.pool, async (client) => {
      await this.destination(client);
      const source = (
        await client.query(
          `SELECT s.request_sha256,s.state,s.product_id,s.evidence,b.operator_id FROM zuma.catalog_source_items s JOIN zuma.catalog_import_batches b ON b.id=s.batch_id WHERE s.id=$1`,
          [sourceUuid("source", identity)],
        )
      ).rows[0];
      if (
        !source ||
        source.request_sha256 !== digest(item) ||
        digest(source.evidence) !== digest(item) ||
        source.product_id !== productId ||
        source.state !== "imported" ||
        source.operator_id !== this.operatorId
      ) {
        throw new CatalogImportError("conflict");
      }
      const actor = (
        await client.query("SELECT user_id FROM zuma.admin_identity WHERE user_id=$1 AND enabled", [
          this.operatorId,
        ])
      ).rows;
      if (actor.length !== 1) {
        throw new CatalogImportError("operator_invalid");
      }
      const batch = (
        await client.query("SELECT operator_id FROM zuma.catalog_import_batches WHERE id=$1", [
          this.batchId,
        ])
      ).rows[0];
      if (batch?.operator_id !== this.operatorId) {
        throw new CatalogImportError("operator_invalid");
      }
      const product = (
        await client.query(
          "SELECT status,primary_image_url,p.name,b.slug AS brand_slug,c.slug AS category_slug FROM zuma.products p JOIN zuma.brands b ON b.id=p.brand_id JOIN zuma.categories c ON c.id=p.category_id WHERE p.id=$1 FOR UPDATE OF p FOR SHARE OF b,c",
          [productId],
        )
      ).rows[0];
      const provisional = this.provisionalMissing && product?.status === "published";
      if (!product || (product.status !== "draft" && !provisional)) {
        throw new CatalogImportError("conflict");
      }
      const expectedName =
        item.name + (item.specifications.variant ? " — " + item.specifications.variant : "");
      if (
        product.name !== expectedName ||
        product.brand_slug !== item.brand ||
        product.category_slug !== item.category
      ) {
        throw new CatalogImportError("conflict");
      }
      if (provisional) {
        const approval = (
          await client.query(
            `SELECT a.administrator_id,a.decision,v.sku FROM zuma.catalog_commercial_approvals a
             JOIN zuma.product_variants v ON v.id=a.variant_id AND v.product_id=$2
             WHERE a.source_id=$1`,
            [sourceUuid("source", identity), productId],
          )
        ).rows[0];
        const proof = approval?.decision?.provisional;
        if (
          approval?.administrator_id !== this.operatorId ||
          approval?.decision?.publish !== true ||
          proof?.purpose !== PROVISIONAL_PURPOSE ||
          proof?.projectRef !== "emdbwbiybqbotwdtlula" ||
          proof?.commercialApproval !== false ||
          proof?.genericImage !== true ||
          proof?.stockSimulated !== true ||
          !approval?.sku?.startsWith("ZUMA-TEST-")
        ) {
          throw new CatalogImportError("conflict");
        }
      }
      const rows = (
        await client.query(
          "SELECT id,administrator_id,object_key,sha256,bytes,width,height,state,position FROM zuma.product_photos WHERE product_id=$1 ORDER BY id FOR UPDATE",
          [productId],
        )
      ).rows;
      // Una fotografía manual o un objeto diferente nunca se reemplazan.
      if (rows.some((r) => r.id !== photoId) || rows.length > 1) {
        throw new CatalogImportError("conflict");
      }
      const row = rows[0];
      if (
        row &&
        (row.administrator_id !== this.operatorId ||
          row.object_key !== key ||
          row.sha256 !== photo.sha256 ||
          Number(row.bytes) !== photo.bytes ||
          row.width !== photo.width ||
          row.height !== photo.height ||
          !["pending", "attached"].includes(row.state))
      ) {
        throw new CatalogImportError("conflict");
      }
      const attached = row?.state === "attached";
      if (
        product.primary_image_url !==
          (attached ? photoUrl(key) : provisional ? photoUrl(PROVISIONAL_PLACEHOLDER_KEY) : null) ||
        (attached && row.position !== 0)
      ) {
        throw new CatalogImportError("conflict");
      }
      return work(client, { productId, photoId, key, attached }, rows);
    });
  }
  async reserve(item: CatalogSourceItem, photo: ImportPhoto) {
    return this.write(item, photo, async (client, claim, rows) => {
      if (!rows.length) {
        await client.query(
          `INSERT INTO zuma.product_photos(id,product_id,administrator_id,object_key,sha256,bytes,width,height,alt,state) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending')`,
          [
            claim.photoId,
            claim.productId,
            this.operatorId,
            claim.key,
            photo.sha256,
            photo.bytes,
            photo.width,
            photo.height,
            item.name,
          ],
        );
      }
      return claim;
    });
  }
  async attach(item: CatalogSourceItem, photo: ImportPhoto, expected: SupplementalClaim) {
    return this.write(item, photo, async (client, claim, rows) => {
      if (claim.key !== expected.key || claim.photoId !== expected.photoId || !rows.length) {
        throw new CatalogImportError("conflict");
      }
      if (claim.attached) {
        return false;
      }
      await client.query(
        "UPDATE zuma.product_photos SET state='attached',position=0,updated_at=now() WHERE id=$1 AND state='pending'",
        [claim.photoId],
      );
      await client.query(
        "UPDATE zuma.products SET primary_image_url=$2,primary_image_alt=$3 WHERE id=$1",
        [claim.productId, photoUrl(claim.key), item.name],
      );
      return true;
    });
  }
}
