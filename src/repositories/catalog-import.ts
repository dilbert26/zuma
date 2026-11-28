import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import type { CatalogSourceItem } from "../schemas/catalog-import.ts";
import { digest, sourceIdentity, sourceUuid } from "../services/catalog/import-manifest.ts";
import { RepositoryError, withTransaction, type CatalogPool } from "./database.ts";
import { PHOTO_BASE, PHOTO_BUCKET } from "../schemas/product-photos.ts";

export interface ImportPhoto {
  data: Buffer;
  sha256: string;
  bytes: number;
  width: number;
  height: number;
}
export interface ImportClaim {
  id: string;
  productId: string;
  photoId: string | null;
  key: string | null;
  lease: string;
  complete: boolean;
  created?: boolean;
}
export interface ImportStore {
  claim(item: CatalogSourceItem, photo: ImportPhoto | null): Promise<ImportClaim>;
  complete(item: CatalogSourceItem, claim: ImportClaim): Promise<void>;
}
export class CatalogImportError extends RepositoryError {
  readonly reason: "conflict" | "busy" | "target_invalid" | "operator_invalid" | "integrity_failed";
  constructor(reason: CatalogImportError["reason"]) {
    super("storage_error");
    this.reason = reason;
  }
}
const brands = { esika: "Ésika", cyzone: "Cyzone", lbel: "L'Bel" };
const categories: Record<CatalogSourceItem["category"], string> = {
  perfumes: "Perfumes",
  maquillaje: "Maquillaje",
  "cuidado-facial": "Cuidado facial",
  "cuidado-corporal": "Cuidado corporal",
  "cuidado-capilar": "Cuidado capilar",
  accesorios: "Accesorios",
  joyeria: "Joyería",
  sets: "Sets y kits",
};

/** Adaptador privado por lotes, sin ruta HTTP ni autenticación simulada.
 * La autorización es la ejecución explícita de la CLI de mantenimiento por el
 * propietario; el lote identifica al administrador existente, no crea su sesión.
 * Todas las escrituras usan zuma_app y se limitan a filas nuevas del lote. */
export class CatalogImportRepository implements ImportStore {
  private readonly pool: CatalogPool;
  private readonly batchId: string;
  private readonly operatorId: string;
  private readonly destination: (client: PoolClient) => Promise<void>;
  constructor(
    pool: CatalogPool,
    batchId: string,
    operatorId: string,
    destination: (client: PoolClient) => Promise<void>,
  ) {
    this.pool = pool;
    this.batchId = batchId;
    this.operatorId = operatorId;
    this.destination = destination;
  }

  private transaction<T>(work: (client: PoolClient) => Promise<T>) {
    return withTransaction(this.pool, async (client) => {
      await this.destination(client);
      const operator = await client.query(
        "SELECT user_id FROM zuma.admin_identity WHERE user_id=$1 AND enabled",
        [this.operatorId],
      );
      if (operator.rowCount !== 1) {
        throw new CatalogImportError("operator_invalid");
      }
      return work(client);
    });
  }

  async batch(manifestSha: string, documents: unknown) {
    await this.transaction(async (client) => {
      await client.query(
        `INSERT INTO zuma.catalog_import_batches
        (id,manifest_sha256,campaign,project_ref,operator_id,documents,rights_confirmed)
        VALUES ($1,$2,'2026-18','emdbwbiybqbotwdtlula',$3,$4,true) ON CONFLICT (id) DO NOTHING`,
        [this.batchId, manifestSha, this.operatorId, JSON.stringify(documents)],
      );
      const result = await client.query(
        "SELECT manifest_sha256,operator_id,documents FROM zuma.catalog_import_batches WHERE id=$1",
        [this.batchId],
      );
      const row = result.rows[0];
      if (
        !row ||
        row.manifest_sha256 !== manifestSha ||
        row.operator_id !== this.operatorId ||
        digest(row.documents) !== digest(documents)
      ) {
        throw new CatalogImportError("conflict");
      }
    });
  }

  async claim(item: CatalogSourceItem, photo: ImportPhoto | null): Promise<ImportClaim> {
    const identity = sourceIdentity(item),
      request = digest(item),
      id = sourceUuid("source", identity),
      productId = sourceUuid("product", identity),
      photoId = photo ? sourceUuid("photo", identity + ":" + photo.sha256) : null,
      key = photoId ? `products/${productId}/${photoId}.webp` : null,
      lease = randomUUID();
    return this.transaction(async (client) => {
      // Serializa solo esta fase breve; no hay I/O de Storage dentro de ella.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
        "catalog-source:" + identity,
      ]);
      const existing = await client.query(
        "SELECT request_sha256,product_id,photo_id,state,lease_until>now() AS busy,batch_id FROM zuma.catalog_source_items WHERE id=$1 FOR UPDATE",
        [id],
      );
      const row = existing.rows[0];
      if (row) {
        if (
          row.request_sha256 !== request ||
          row.product_id !== productId ||
          row.photo_id !== photoId ||
          row.batch_id !== this.batchId
        ) {
          throw new CatalogImportError("conflict");
        }
        if (row.state === "imported") {
          return { id, productId, photoId, key, lease, complete: true };
        }
        if (row.busy) {
          throw new CatalogImportError("busy");
        }
        const product = await client.query(
          "SELECT status,primary_image_url FROM zuma.products WHERE id=$1 FOR UPDATE",
          [productId],
        );
        if (product.rows[0]?.status !== "draft" || product.rows[0]?.primary_image_url !== null) {
          throw new CatalogImportError("conflict");
        }
        await client.query(
          "UPDATE zuma.catalog_source_items SET lease_id=$2,lease_until=now()+interval '2 minutes',updated_at=now() WHERE id=$1",
          [id, lease],
        );
        return { id, productId, photoId, key, lease, complete: false };
      }
      const taxonomy = async (table: "brands" | "categories", slug: string, name: string) => {
        const found = await client.query(`SELECT id,name FROM zuma.${table} WHERE slug=$1`, [slug]);
        if (found.rows[0]) {
          if (found.rows[0].name !== name) {
            throw new CatalogImportError("conflict");
          }
          return found.rows[0].id as string;
        }
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended('catalog-taxonomy',0))");
        const repeated = await client.query(`SELECT id,name FROM zuma.${table} WHERE slug=$1`, [
          slug,
        ]);
        if (repeated.rows[0]) {
          if (repeated.rows[0].name !== name) {
            throw new CatalogImportError("conflict");
          }
          return repeated.rows[0].id as string;
        }
        const identifier = sourceUuid(table, slug);
        await client.query(
          `INSERT INTO zuma.${table}(id,name,slug,is_active) VALUES ($1,$2,$3,false)`,
          [identifier, name, slug],
        );
        return identifier;
      };
      const brandId = await taxonomy("brands", item.brand, brands[item.brand]);
      const categoryId = await taxonomy("categories", item.category, categories[item.category]);
      const name =
        item.name + (item.specifications.variant ? " — " + item.specifications.variant : "");
      if (name.length > 200) {
        throw new CatalogImportError("integrity_failed");
      }
      const specifications = item.specifications;
      const description = [
        item.description,
        specifications.presentation,
        specifications.netContent
          ? specifications.netContent.value + " " + specifications.netContent.unit
          : null,
        specifications.dimensions?.asPrinted,
      ]
        .filter(Boolean)
        .join(". ");
      await client.query(
        `INSERT INTO zuma.products(id,brand_id,category_id,name,slug,description,status,is_featured)
        VALUES ($1,$2,$3,$4,$5,$6,'draft',false)`,
        [
          productId,
          brandId,
          categoryId,
          name,
          `catalogo-${item.brand}-${item.code}-${identity.slice(0, 12)}`,
          description,
        ],
      );
      if (photo) {
        await client.query(
          `INSERT INTO zuma.product_photos
        (id,product_id,administrator_id,object_key,sha256,bytes,width,height,alt,state)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'pending')`,
          [
            photoId,
            productId,
            this.operatorId,
            key,
            photo.sha256,
            photo.bytes,
            photo.width,
            photo.height,
            name,
          ],
        );
      }
      await client.query(
        `INSERT INTO zuma.catalog_source_items
        (id,batch_id,identity_sha256,request_sha256,brand,commercial_code,product_id,sale_unit,net_quantity,net_unit,piece_count,specifications,evidence,state,photo_id,lease_id,lease_until)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$16,$14,$15,CASE WHEN $15::uuid IS NULL THEN NULL ELSE now()+interval '2 minutes' END)`,
        [
          id,
          this.batchId,
          identity,
          request,
          item.brand,
          item.code,
          productId,
          specifications.saleUnit,
          specifications.netContent?.value ?? null,
          specifications.netContent?.unit ?? null,
          specifications.pieces,
          JSON.stringify(specifications),
          JSON.stringify(item),
          photoId,
          photo ? lease : null,
          photo ? "prepared" : "imported",
        ],
      );
      // Sin Storage, el borrador y la evidencia quedan completos atómicamente.
      return { id, productId, photoId, key, lease, complete: !photo, created: !photo };
    });
  }

  async complete(item: CatalogSourceItem, claim: ImportClaim) {
    await this.transaction(async (client) => {
      const found = await client.query(
        `SELECT request_sha256 FROM zuma.catalog_source_items
        WHERE id=$1 AND batch_id=$2 AND lease_id=$3 AND lease_until>now() AND state='prepared' FOR UPDATE`,
        [claim.id, this.batchId, claim.lease],
      );
      if (found.rows[0]?.request_sha256 !== digest(item)) {
        throw new CatalogImportError("conflict");
      }
      const owned = await client.query(
        "SELECT status,primary_image_url FROM zuma.products WHERE id=$1 FOR UPDATE",
        [claim.productId],
      );
      if (owned.rows[0]?.status !== "draft" || owned.rows[0]?.primary_image_url !== null) {
        throw new CatalogImportError("conflict");
      }
      if (claim.photoId) {
        const attached = await client.query(
          `UPDATE zuma.product_photos SET state='attached',position=0,updated_at=now()
          WHERE id=$1 AND product_id=$2 AND object_key=$3 AND administrator_id=$4 AND state='pending' RETURNING alt`,
          [claim.photoId, claim.productId, claim.key, this.operatorId],
        );
        if (attached.rowCount !== 1) {
          throw new CatalogImportError("conflict");
        }
        await client.query(
          "UPDATE zuma.products SET primary_image_url=$2,primary_image_alt=$3 WHERE id=$1",
          [
            claim.productId,
            `${PHOTO_BASE}/object/public/${PHOTO_BUCKET}/${claim.key}`,
            attached.rows[0].alt,
          ],
        );
      }
      await client.query(
        "UPDATE zuma.catalog_source_items SET state='imported',lease_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",
        [claim.id],
      );
    });
  }
}
