import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import type { PublicProduct } from "../types/catalog";
import {
  brandInputSchema,
  brandSchema,
  categoryInputSchema,
  categorySchema,
  catalogIdSchema,
  productInputSchema,
  productSchema,
  variantInputSchema,
  variantSchema,
  adminCatalogProductSchema,
  publicProductSchema,
} from "../schemas/catalog.ts";
import { RepositoryError, withClient, withTransaction } from "./database.ts";
import type { CatalogPool } from "./database.ts";
import { ProductPhotoRepository } from "./product-photos.ts";
import { isProvisionalSku, provisionalProductRestriction } from "../config/provisional-catalog.ts";

const pageSize = z.number().int().min(1).max(100);
const active = z.boolean();
const PRODUCT_COLUMNS = `id, brand_id AS "brandId", category_id AS "categoryId", name, slug,
  description, status, is_featured AS "isFeatured",
  CASE WHEN primary_image_url IS NULL THEN NULL ELSE
    jsonb_build_object('url', primary_image_url, 'alt', primary_image_alt) END AS "primaryImage"`;
const VARIANT_COLUMNS = `id, product_id AS "productId", sku, label,
  acquisition_cost_cents::text AS "acquisitionCostCents",
  regular_price_cents::text AS "regularPriceCents",
  availability_mode AS "availabilityMode", is_active AS "isActive"`;

// Los únicos identificadores interpolados son estas dos tablas constantes del código.
class CatalogConnection {
  protected readonly pool: CatalogPool;
  private readonly client?: PoolClient;
  constructor(pool: CatalogPool, client?: PoolClient) {
    this.pool = pool;
    this.client = client;
  }
  protected read<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.client ? work(this.client) : withClient(this.pool, work);
  }
  protected transaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    return this.client ? work(this.client) : withTransaction(this.pool, work);
  }
}

class TaxonomyRepository extends CatalogConnection {
  private readonly table: "zuma.brands" | "zuma.categories";
  constructor(pool: CatalogPool, kind: "brands" | "categories", client?: PoolClient) {
    super(pool, client);
    this.table = kind === "brands" ? "zuma.brands" : "zuma.categories";
  }
  private input(value: unknown, update = false) {
    const schema = this.table === "zuma.brands" ? brandInputSchema : categoryInputSchema;
    return (update ? schema.extend({ isActive: active }) : schema).parse(value);
  }
  private record(value: unknown) {
    return (this.table === "zuma.brands" ? brandSchema : categorySchema).parse(value);
  }
  async create(value: unknown) {
    const input = this.input(value);
    return this.read(async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO ${this.table} (id, name, slug, is_active) VALUES ($1,$2,$3,$4)
         RETURNING id, name, slug, is_active AS "isActive"`,
        [randomUUID(), input.name, input.slug, input.isActive],
      );
      return this.record(result.rows[0]);
    });
  }
  async get(identifier: string) {
    const id = catalogIdSchema.parse(identifier);
    return this.read(async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT id,name,slug,is_active AS "isActive" FROM ${this.table} WHERE id=$1`,
        [id],
      );
      return result.rows[0] ? this.record(result.rows[0]) : null;
    });
  }
  async list(limit = 100) {
    pageSize.parse(limit);
    return this.read(async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `SELECT id,name,slug,is_active AS "isActive" FROM ${this.table} ORDER BY slug LIMIT $1`,
        [limit],
      );
      return result.rows.map((row) => this.record(row));
    });
  }
  async update(identifier: string, value: unknown) {
    const id = catalogIdSchema.parse(identifier);
    const input = this.input(value, true);
    return this.read(async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE ${this.table} SET name=$2,slug=$3,is_active=$4 WHERE id=$1
         RETURNING id,name,slug,is_active AS "isActive"`,
        [id, input.name, input.slug, input.isActive],
      );
      if (!result.rows[0]) {
        throw new RepositoryError("not_found");
      }
      return this.record(result.rows[0]);
    });
  }
  async setActive(identifier: string, value: boolean) {
    const id = catalogIdSchema.parse(identifier);
    active.parse(value);
    return this.read(async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `UPDATE ${this.table} SET is_active=$2 WHERE id=$1
         RETURNING id,name,slug,is_active AS "isActive"`,
        [id, value],
      );
      if (!result.rows[0]) {
        throw new RepositoryError("not_found");
      }
      return this.record(result.rows[0]);
    });
  }
}

async function lockProduct(client: PoolClient, id: string) {
  const result = await client.query<Record<string, unknown>>(
    `SELECT ${PRODUCT_COLUMNS} FROM zuma.products WHERE id=$1 FOR UPDATE`,
    [id],
  );
  if (!result.rows[0]) {
    throw new RepositoryError("not_found");
  }
  return productSchema.parse(result.rows[0]);
}

async function checkPublication(
  client: PoolClient,
  id: string,
  input: z.output<typeof productInputSchema>,
) {
  if (input.status !== "published") {
    return;
  }
  if (!input.primaryImage) {
    throw new RepositoryError("publication_invalid");
  }
  const result = await client.query<{ valid: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM zuma.product_variants WHERE product_id=$1 AND is_active)
      AND EXISTS(SELECT 1 FROM zuma.categories WHERE id=$2 AND is_active)
      AND ($3::uuid IS NULL OR EXISTS(SELECT 1 FROM zuma.brands WHERE id=$3 AND is_active)) AS valid`,
    [id, input.categoryId, input.brandId],
  );
  if (result.rows[0]?.valid !== true) {
    throw new RepositoryError("publication_invalid");
  }
}

async function checkVariantDeactivation(
  client: PoolClient,
  product: z.output<typeof productSchema>,
  variantId: string,
  isActive: boolean,
) {
  if (product.status !== "published" || isActive) {
    return;
  }
  const result = await client.query<{ valid: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM zuma.product_variants
      WHERE product_id=$1 AND id<>$2 AND is_active) AS valid`,
    [product.id, variantId],
  );
  if (result.rows[0]?.valid !== true) {
    throw new RepositoryError("publication_invalid");
  }
}

// Una sola sentencia/snapshot para cada agregado, con columnas explícitas.
const ADMIN_PRODUCT_SQL = `SELECT p.id,p.brand_id AS "brandId",p.category_id AS "categoryId",
 p.name,p.slug,p.description,p.status,p.is_featured AS "isFeatured",
 CASE WHEN p.primary_image_url IS NULL THEN NULL ELSE jsonb_build_object(
   'url',p.primary_image_url,'alt',p.primary_image_alt) END AS "primaryImage",
 CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object(
   'id',b.id,'name',b.name,'slug',b.slug,'isActive',b.is_active) END AS brand,
 jsonb_build_object('id',c.id,'name',c.name,'slug',c.slug,'isActive',c.is_active) AS category,
 COALESCE((SELECT jsonb_agg(jsonb_build_object('id',v.id,'productId',v.product_id,
   'sku',v.sku,'label',v.label,'acquisitionCostCents',v.acquisition_cost_cents::text,
   'regularPriceCents',v.regular_price_cents::text,'availabilityMode',v.availability_mode,
   'isActive',v.is_active) ORDER BY v.sku) FROM zuma.product_variants v
   WHERE v.product_id=p.id),'[]'::jsonb) AS variants
 FROM zuma.products p JOIN zuma.categories c ON c.id=p.category_id
 LEFT JOIN zuma.brands b ON b.id=p.brand_id WHERE p.id=$1`;

const PUBLIC_PRODUCT_SQL = `SELECT jsonb_build_object(
 'id',p.id,'name',p.name,'slug',p.slug,'description',p.description,'currency','BOB',
 'isFeatured',p.is_featured,
 'brand',CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('id',b.id,'name',b.name,'slug',b.slug) END,
 'category',jsonb_build_object('id',c.id,'name',c.name,'slug',c.slug),
 'primaryImage',jsonb_build_object('url',p.primary_image_url,'alt',p.primary_image_alt),
 'variants',(SELECT jsonb_agg(jsonb_build_object('id',v.id,'sku',v.sku,'label',v.label,
   'regularPriceCents',v.regular_price_cents::text,'availabilityMode',v.availability_mode)
   ORDER BY v.sku) FROM zuma.product_variants v WHERE v.product_id=p.id AND v.is_active)
 ) AS product FROM zuma.products p JOIN zuma.categories c ON c.id=p.category_id
 LEFT JOIN zuma.brands b ON b.id=p.brand_id
 WHERE p.status='published' AND c.is_active AND (b.id IS NULL OR b.is_active)
 AND p.primary_image_url IS NOT NULL
 AND EXISTS(SELECT 1 FROM zuma.product_variants v WHERE v.product_id=p.id AND v.is_active)`;

/** No conecta al construirse. El servidor inyectará el pool existente; no se importa db.ts. */
export class CatalogRepository extends CatalogConnection {
  private readonly photosEnabled: boolean;
  readonly brands: TaxonomyRepository;
  readonly categories: TaxonomyRepository;
  constructor(pool: CatalogPool, client?: PoolClient, photosEnabled = false) {
    super(pool, client);
    this.photosEnabled = photosEnabled;
    this.brands = new TaxonomyRepository(pool, "brands", client);
    this.categories = new TaxonomyRepository(pool, "categories", client);
  }
  async createProduct(value: unknown) {
    const input = productInputSchema.parse(value);
    if (input.status === "published") {
      throw new RepositoryError("publication_invalid");
    }
    return this.read(async (client) => {
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO zuma.products (id,brand_id,category_id,name,slug,description,status,
          is_featured,primary_image_url,primary_image_alt) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
          RETURNING ${PRODUCT_COLUMNS}`,
        [
          randomUUID(),
          input.brandId,
          input.categoryId,
          input.name,
          input.slug,
          input.description,
          input.status,
          input.isFeatured,
          input.primaryImage?.url ?? null,
          input.primaryImage?.alt ?? null,
        ],
      );
      return productSchema.parse(result.rows[0]);
    });
  }
  async updateProduct(identifier: string, value: unknown) {
    const id = catalogIdSchema.parse(identifier),
      input = productInputSchema.parse(value);
    return this.transaction(async (client) => {
      await lockProduct(client, id);
      await checkPublication(client, id, input);
      const result = await client.query<Record<string, unknown>>(
        `UPDATE zuma.products SET brand_id=$2,category_id=$3,name=$4,slug=$5,description=$6,
         status=$7,is_featured=$8,primary_image_url=$9,primary_image_alt=$10 WHERE id=$1
         RETURNING ${PRODUCT_COLUMNS}`,
        [
          id,
          input.brandId,
          input.categoryId,
          input.name,
          input.slug,
          input.description,
          input.status,
          input.isFeatured,
          input.primaryImage?.url ?? null,
          input.primaryImage?.alt ?? null,
        ],
      );
      return productSchema.parse(result.rows[0]);
    });
  }
  async deactivateProduct(identifier: string) {
    const id = catalogIdSchema.parse(identifier);
    return this.transaction(async (client) => {
      await lockProduct(client, id);
      const result = await client.query<Record<string, unknown>>(
        `UPDATE zuma.products SET status='disabled' WHERE id=$1 RETURNING ${PRODUCT_COLUMNS}`,
        [id],
      );
      return productSchema.parse(result.rows[0]);
    });
  }
  async createVariant(productIdentifier: string, value: unknown) {
    const productId = catalogIdSchema.parse(productIdentifier),
      input = variantInputSchema.parse(value);
    return this.transaction(async (client) => {
      await lockProduct(client, productId);
      const count = await client.query<{ count: number }>(
        "SELECT count(*)::integer AS count FROM zuma.product_variants WHERE product_id=$1",
        [productId],
      );
      if (count.rows[0].count >= 1000) {
        throw new RepositoryError("variant_limit");
      }
      const result = await client.query<Record<string, unknown>>(
        `INSERT INTO zuma.product_variants (id,product_id,sku,label,acquisition_cost_cents,
         regular_price_cents,availability_mode,is_active) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING ${VARIANT_COLUMNS}`,
        [
          randomUUID(),
          productId,
          input.sku,
          input.label,
          input.acquisitionCostCents,
          input.regularPriceCents,
          input.availabilityMode,
          input.isActive,
        ],
      );
      return variantSchema.parse(result.rows[0]);
    });
  }
  private async changeVariant(identifier: string, value: unknown, deactivateOnly: boolean) {
    const id = catalogIdSchema.parse(identifier);
    const input = deactivateOnly
      ? null
      : variantInputSchema.extend({ isActive: active }).parse(value);
    return this.transaction(async (client) => {
      const owner = await client.query<{ productId: string; sku?: string }>(
        'SELECT product_id AS "productId",sku FROM zuma.product_variants WHERE id=$1',
        [id],
      );
      if (!owner.rows[0]) {
        throw new RepositoryError("not_found");
      }
      if (
        input &&
        owner.rows[0].sku &&
        isProvisionalSku(owner.rows[0].sku) &&
        !isProvisionalSku(input.sku)
      ) {
        throw new RepositoryError("publication_invalid");
      }
      const parent = await lockProduct(client, catalogIdSchema.parse(owner.rows[0].productId));
      await checkVariantDeactivation(client, parent, id, input?.isActive ?? false);
      const result = input
        ? await client.query<Record<string, unknown>>(
            `UPDATE zuma.product_variants SET sku=$2,label=$3,acquisition_cost_cents=$4,
           regular_price_cents=$5,availability_mode=$6,is_active=$7 WHERE id=$1 RETURNING ${VARIANT_COLUMNS}`,
            [
              id,
              input.sku,
              input.label,
              input.acquisitionCostCents,
              input.regularPriceCents,
              input.availabilityMode,
              input.isActive,
            ],
          )
        : await client.query<Record<string, unknown>>(
            `UPDATE zuma.product_variants SET is_active=false WHERE id=$1 RETURNING ${VARIANT_COLUMNS}`,
            [id],
          );
      if (!result.rows[0]) {
        throw new RepositoryError("not_found");
      }
      return variantSchema.parse(result.rows[0]);
    });
  }
  updateVariant(id: string, value: unknown) {
    return this.changeVariant(id, value, false);
  }
  deactivateVariant(id: string) {
    return this.changeVariant(id, null, true);
  }
  async getAdminProduct(identifier: string) {
    const id = catalogIdSchema.parse(identifier);
    return this.read(async (client) => {
      const result = await client.query<Record<string, unknown>>(ADMIN_PRODUCT_SQL, [id]);
      return result.rows[0] ? adminCatalogProductSchema.parse(result.rows[0]) : null;
    });
  }
  async getPublicProduct(identifier: string): Promise<PublicProduct | null> {
    const id = catalogIdSchema.parse(identifier);
    return this.read(async (client) => {
      const result = await client.query<{ product: unknown }>(
        PUBLIC_PRODUCT_SQL + provisionalProductRestriction() + " AND p.id=$1",
        [id],
      );
      return result.rows[0] ? publicProductSchema.parse(result.rows[0].product) : null;
    });
  }
  async listPublicProducts(limit = 100): Promise<PublicProduct[]> {
    pageSize.parse(limit);
    return this.read(async (client) => {
      const result = await client.query<{ product: unknown }>(
        PUBLIC_PRODUCT_SQL + provisionalProductRestriction() + " ORDER BY p.slug LIMIT $1",
        [limit],
      );
      return result.rows.map((row) => publicProductSchema.parse(row.product));
    });
  }

  async listAdminProducts(search = "", offset = 0) {
    const term = z.string().trim().max(100).parse(search);
    z.number().int().min(0).max(1000000).parse(offset);
    return this.read(async (client) => {
      const result = await client.query<{
        id: string;
        name: string;
        slug: string;
        status: "draft" | "published" | "disabled";
        variantCount: number;
      }>(
        `SELECT p.id,p.name,p.slug,p.status,(SELECT count(*)::integer FROM zuma.product_variants v WHERE v.product_id=p.id) AS "variantCount"
         FROM zuma.products p LEFT JOIN zuma.brands b ON b.id=p.brand_id
         WHERE $1='' OR strpos(lower(p.name),lower($1))>0 OR strpos(lower(COALESCE(b.name,'')),lower($1))>0
         OR EXISTS(SELECT 1 FROM zuma.product_variants v WHERE v.product_id=p.id AND strpos(lower(v.sku),lower($1))>0)
         ORDER BY p.name,p.id LIMIT 21 OFFSET $2`,
        [term, offset],
      );
      return { items: result.rows.slice(0, 20), hasMore: result.rows.length > 20 };
    });
  }

  async administrativeSummary() {
    return this.read(async (client) => {
      const result = await client.query(`SELECT count(*)::integer AS total,
        count(*) FILTER(WHERE status='published')::integer AS published,
        count(*) FILTER(WHERE status='draft')::integer AS draft FROM zuma.products`);
      return z
        .strictObject({
          total: z.number().int().nonnegative(),
          published: z.number().int().nonnegative(),
          draft: z.number().int().nonnegative(),
        })
        .parse(result.rows[0]);
    });
  }

  async getPublicProductBySlug(slug: string): Promise<PublicProduct | null> {
    const value = productInputSchema.shape.slug.parse(slug);
    const product = await this.read(async (client) => {
      const result = await client.query<{ product: unknown }>(
        PUBLIC_PRODUCT_SQL + provisionalProductRestriction() + " AND p.slug=$1",
        [value],
      );
      return result.rows[0] ? publicProductSchema.parse(result.rows[0].product) : null;
    });
    if (product && this.photosEnabled) {
      product.images = await new ProductPhotoRepository(this.pool).publicGallery(product.id);
    }
    return product;
  }
}
