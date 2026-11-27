import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import { CatalogRepository } from "./catalog.ts";
import { withTransaction, RepositoryError, type CatalogPool } from "./database.ts";
import { appendAdministratorAudit, lockAdministrativeAuthorization } from "./administration.ts";
import { CreationError } from "../services/administration/creation-error.ts";
import {
  creationRequestSchema,
  creationPhotoSchema,
  type CreationRequest,
  type CreationStatus,
} from "../schemas/product-creation.ts";
import { catalogIdSchema } from "../schemas/catalog.ts";
import { photoRecordSchema, photoUrl, type PhotoRecord } from "../schemas/product-photos.ts";
import type { AdministratorPrincipal } from "../types/administration.ts";

const operationSchema = z.object({
  id: catalogIdSchema,
  administratorId: z.string(),
  productId: catalogIdSchema,
  requestSha256: z.string(),
  desiredStatus: z.enum(["draft", "published", "disabled"]),
  photos: z.array(creationPhotoSchema).max(8),
  state: z.enum(["pending", "completed"]),
  transferToken: catalogIdSchema.nullable(),
});
export type CreationOperation = z.infer<typeof operationSchema>;
export function creationFingerprint(request: CreationRequest) {
  const canonical = {
    ...request,
    variants: [...request.variants].sort((a, b) => a.sku.localeCompare(b.sku, "en")),
  };
  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}
export function creationStatus(operation: CreationOperation): CreationStatus {
  return { operationId: operation.id, productId: operation.productId, state: operation.state };
}
export interface CreationContext {
  get(): Promise<CreationOperation>;
  start(request: CreationRequest): Promise<CreationOperation>;
  request(operation: CreationOperation): Promise<CreationRequest>;
  photos(productId: string): Promise<PhotoRecord[]>;
  reserve(operation: CreationOperation, row: PhotoRecord): Promise<void>;
  claimTransfer(): Promise<string>;
  assertTransfer(token: string): Promise<void>;
  releaseTransfer(token: string): Promise<void>;
  finish(operation: CreationOperation, verified: PhotoRecord[]): Promise<CreationOperation>;
}
export interface CreationStore {
  run<T>(
    id: string,
    actor: AdministratorPrincipal,
    work: (context: CreationContext) => Promise<T>,
  ): Promise<T>;
}

export class ProductCreationRepository implements CreationStore {
  private readonly pool: CatalogPool;
  constructor(pool: CatalogPool) {
    this.pool = pool;
  }
  async pendingForProduct(productId: string, administratorId: string): Promise<string | null> {
    return withTransaction(this.pool, async (client) => {
      const r = await client.query(
        "SELECT id,administrator_id FROM zuma.product_creation_operations WHERE product_id=$1 AND state='pending'",
        [catalogIdSchema.parse(productId)],
      );
      if (!r.rows[0]) {
        return null;
      }
      if (r.rows[0].administrator_id !== administratorId) {
        throw new RepositoryError("constraint_violation");
      }
      return catalogIdSchema.parse(r.rows[0].id);
    });
  }
  async run<T>(
    identifier: string,
    actor: AdministratorPrincipal,
    work: (context: CreationContext) => Promise<T>,
  ): Promise<T> {
    const id = catalogIdSchema.parse(identifier);
    try {
      return await withTransaction(this.pool, async (client) => {
        try {
          await lockAdministrativeAuthorization(client, actor);
          const lock = await client.query(
            "SELECT pg_try_advisory_xact_lock(hashtextextended($1, 928434)) AS acquired",
            [id],
          );
          if (lock.rows[0]?.acquired !== true) {
            throw new CreationError("busy");
          }
          return await work(new LockedCreation(client, this.pool, id, actor));
        } catch (error) {
          if (error instanceof CreationError) {
            throw new RepositoryError(`creation_${error.code}`);
          }
          throw error;
        }
      });
    } catch (error) {
      // withTransaction conserva solo RepositoryError. Transportar códigos controlados
      // a través del adaptador inferior, sin incluir SQL, entradas ni errores originales.
      if (error instanceof RepositoryError && error.code.startsWith("creation_")) {
        throw new CreationError(error.code.slice(9) as CreationError["code"]);
      }
      throw error;
    }
  }
}

class LockedCreation implements CreationContext {
  private readonly client: PoolClient;
  private readonly pool: CatalogPool;
  private readonly id: string;
  private readonly actor: AdministratorPrincipal;
  constructor(client: PoolClient, pool: CatalogPool, id: string, actor: AdministratorPrincipal) {
    this.client = client;
    this.pool = pool;
    this.id = id;
    this.actor = actor;
  }
  private async find() {
    const r = await this.client.query(
      `SELECT id,administrator_id AS "administratorId",product_id AS "productId",request_sha256 AS "requestSha256",desired_status AS "desiredStatus",photo_manifest AS photos,state,transfer_token AS "transferToken" FROM zuma.product_creation_operations WHERE id=$1 FOR UPDATE`,
      [this.id],
    );
    if (!r.rows[0]) {
      return null;
    }
    const op = operationSchema.parse(r.rows[0]);
    if (op.administratorId !== this.actor.administratorId) {
      throw new CreationError("forbidden");
    }
    return op;
  }
  async get() {
    const op = await this.find();
    if (!op) {
      throw new CreationError("not_found");
    }
    return op;
  }
  async start(request: CreationRequest) {
    if (request.operationId !== this.id) {
      throw new CreationError("conflict");
    }
    const existing = await this.find(),
      digest = creationFingerprint(request);
    if (existing) {
      if (existing.requestSha256 !== digest) {
        throw new CreationError("conflict");
      }
      return existing;
    }
    const repo = new CatalogRepository(this.pool, this.client);
    const product = await repo.createProduct({
      ...request.product,
      status: "draft",
      primaryImage: null,
    });
    for (const variant of request.variants) {
      const saved = await repo.createVariant(product.id, variant);
      await appendAdministratorAudit(this.client, this.actor.administratorId, {
        entity: "variant",
        entityId: saved.id,
        operation: "create",
        changedFields: [
          "sku",
          "label",
          "acquisitionCostCents",
          "regularPriceCents",
          "availabilityMode",
          "isActive",
        ],
      });
    }
    await this.client.query(
      "INSERT INTO zuma.product_creation_operations (id,administrator_id,product_id,request_sha256,desired_status,photo_manifest) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
      [
        this.id,
        this.actor.administratorId,
        product.id,
        digest,
        request.product.status,
        JSON.stringify(request.photos),
      ],
    );
    await appendAdministratorAudit(this.client, this.actor.administratorId, {
      entity: "product",
      entityId: product.id,
      operation: "create",
      changedFields: ["name", "slug", "categoryId", "brandId", "status"],
    });
    return this.get();
  }
  async request(op: CreationOperation) {
    const product = await new CatalogRepository(this.pool, this.client).getAdminProduct(
      op.productId,
    );
    if (!product) {
      throw new CreationError("incomplete");
    }
    return creationRequestSchema.parse({
      operationId: op.id,
      product: {
        name: product.name,
        slug: product.slug,
        description: product.description,
        brandId: product.brandId,
        categoryId: product.categoryId,
        isFeatured: product.isFeatured,
        status: op.desiredStatus,
      },
      variants: product.variants.map((variant) => ({
        sku: variant.sku,
        label: variant.label,
        acquisitionCostCents: variant.acquisitionCostCents,
        regularPriceCents: variant.regularPriceCents,
        availabilityMode: variant.availabilityMode,
        isActive: variant.isActive,
      })),
      photos: op.photos,
    });
  }
  async photos(productId: string) {
    const r = await this.client.query(
      `SELECT id,product_id AS "productId",object_key AS "objectKey",sha256,bytes,width,height,state,position,alt FROM zuma.product_photos WHERE product_id=$1 ORDER BY id`,
      [productId],
    );
    return r.rows.map((row) => photoRecordSchema.parse(row));
  }
  async reserve(op: CreationOperation, value: PhotoRecord) {
    if (op.id !== this.id || op.administratorId !== this.actor.administratorId) {
      throw new CreationError("forbidden");
    }
    const row = photoRecordSchema.parse(value);
    await this.client.query("SELECT id FROM zuma.products WHERE id=$1 FOR UPDATE", [op.productId]);
    const existing = await this.photos(op.productId),
      previous = existing.find((p) => p.id === row.id);
    if (
      row.productId !== op.productId ||
      !op.photos.some((p) => p.id === row.id) ||
      row.objectKey !== `products/${op.productId}/${row.id}.webp` ||
      row.state !== "pending" ||
      row.position !== null
    ) {
      throw new CreationError("conflict");
    }
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(row)) {
        throw new CreationError("conflict");
      }
      return;
    }
    if (existing.length >= op.photos.length) {
      throw new CreationError("conflict");
    }
    await this.client.query(
      "INSERT INTO zuma.product_photos (id,product_id,administrator_id,object_key,sha256,bytes,width,height,alt) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
      [
        row.id,
        row.productId,
        this.actor.administratorId,
        row.objectKey,
        row.sha256,
        row.bytes,
        row.width,
        row.height,
        row.alt,
      ],
    );
  }
  async finish(op: CreationOperation, verified: PhotoRecord[]) {
    if (op.id !== this.id || op.administratorId !== this.actor.administratorId) {
      throw new CreationError("forbidden");
    }
    if (op.state === "completed") {
      return op;
    }
    if (op.transferToken !== null) {
      throw new CreationError("busy");
    }
    await this.client.query("SELECT id FROM zuma.products WHERE id=$1 FOR UPDATE", [op.productId]);
    const current = await this.photos(op.productId),
      request = await this.request(op);
    if (
      creationFingerprint(request) !== op.requestSha256 ||
      JSON.stringify(current) !== JSON.stringify(verified) ||
      current.length !== op.photos.length
    ) {
      throw new CreationError("conflict");
    }
    for (const [position, photo] of op.photos.entries()) {
      if (!current.some((p) => p.id === photo.id && p.state === "pending")) {
        throw new CreationError("incomplete");
      }
      await this.client.query(
        "UPDATE zuma.product_photos SET state='attached',position=$3,updated_at=now() WHERE product_id=$1 AND id=$2",
        [op.productId, photo.id, position],
      );
    }
    const first = op.photos[0];
    await new CatalogRepository(this.pool, this.client).updateProduct(op.productId, {
      ...request.product,
      primaryImage: first
        ? { url: photoUrl(`products/${op.productId}/${first.id}.webp`), alt: first.alt }
        : null,
    });
    await appendAdministratorAudit(this.client, this.actor.administratorId, {
      entity: "product",
      entityId: op.productId,
      operation: op.desiredStatus === "published" ? "publish" : "update",
      changedFields: ["primaryImage", "status"],
    });
    const result = await this.client.query(
      "UPDATE zuma.product_creation_operations SET state='completed',updated_at=now(),completed_at=now() WHERE id=$1 AND administrator_id=$2 AND state='pending'",
      [op.id, this.actor.administratorId],
    );
    if (result.rowCount !== 1) {
      throw new CreationError("incomplete");
    }
    return { ...op, state: "completed" as const };
  }
  async claimTransfer() {
    await this.get();
    const token = randomUUID();
    const result = await this.client.query(
      `UPDATE zuma.product_creation_operations SET transfer_token=$2,
       transfer_expires_at=clock_timestamp()+interval '120 seconds',updated_at=clock_timestamp()
       WHERE id=$1 AND state='pending' AND
       (transfer_token IS NULL OR transfer_expires_at<=clock_timestamp())`,
      [this.id, token],
    );
    if (result.rowCount !== 1) {
      throw new CreationError("busy");
    }
    return token;
  }
  async assertTransfer(identifier: string) {
    await this.get();
    const result = await this.client.query(
      `SELECT (transfer_token=$2 AND transfer_expires_at>clock_timestamp() AND state='pending') AS valid
       FROM zuma.product_creation_operations WHERE id=$1`,
      [this.id, catalogIdSchema.parse(identifier)],
    );
    if (result.rows[0]?.valid !== true) {
      throw new CreationError("busy");
    }
  }
  async releaseTransfer(identifier: string) {
    await this.get();
    const result = await this.client.query(
      `UPDATE zuma.product_creation_operations SET transfer_token=NULL,transfer_expires_at=NULL,updated_at=clock_timestamp()
       WHERE id=$1 AND transfer_token=$2 AND transfer_expires_at>clock_timestamp() AND state='pending'`,
      [this.id, catalogIdSchema.parse(identifier)],
    );
    if (result.rowCount !== 1) {
      throw new CreationError("busy");
    }
  }
}
