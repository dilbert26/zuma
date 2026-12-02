import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { provisionalProductRestriction } from "../config/provisional-catalog.ts";
import { isProvisionalSku, provisionalCatalogEnabled } from "../config/provisional-catalog.ts";
import { verifiedPhotoEvidence, verifiedPhotoSelection } from "./verified-catalog-photos.ts";
import {
  demoCheckoutEnabled,
  isDemoOrder,
  DEMO_CUSTOMER,
  DEMO_PAYMENT,
  DEMO_DELIVERY,
  DEMO_LABEL,
  demoPolicies,
} from "../config/demo-checkout.ts";
import { withClient, withTransaction, RepositoryError, type CatalogPool } from "./database.ts";
import { lockAdministrativeAuthorization } from "./administration.ts";
import { requireFreshAdministrator } from "../services/auth/authorization.ts";
import type { AdministrationAccess, AdministratorPrincipal } from "../types/administration.ts";
import { loadCampaigns, consumePromotions, releasePromotions } from "./promotions.ts";
import { applyPromotions } from "../services/pricing/promotions.ts";
import { promotionSnapshotSchema } from "../schemas/promotions.ts";
import {
  sellerProfileSchema,
  emptySellerProfile,
  fulfillmentActionSchema,
  shippingQuotationSchema,
} from "../schemas/bolivia.ts";
import {
  sellerRequirements,
  shippingAccepted,
  paymentAllowed,
  commercialStage,
} from "../services/commerce/bolivia.ts";
import {
  revisionSchema,
  revisionAcceptanceSchema,
  customerRevisionSchema,
  privacyRequestSchema,
  privacyResolutionSchema,
  administrativePrivacySchema,
} from "../schemas/order-revisions.ts";
import {
  cartSchema,
  checkoutSchema,
  deliveryMethodSchema,
  inventoryAdjustmentSchema,
  orderActionSchema,
  paymentConfirmationSchema,
  paymentMethodSchema,
  policyDraftSchema,
  quoteRequestSchema,
  shopConfigurationSchema,
  shopProductSchema,
  type ShopQuote,
  type QuotedLine,
  type DeliveryMethod,
  type PaymentMethod,
  quotedLineSchema,
} from "../schemas/commerce.ts";

const publicRestriction = () =>
  provisionalProductRestriction() +
  (demoCheckoutEnabled()
    ? " AND EXISTS(SELECT 1 FROM zuma.product_variants demo WHERE demo.product_id=p.id AND demo.is_active AND demo.sku LIKE 'ZUMA-TEST-%') AND NOT EXISTS(SELECT 1 FROM zuma.product_variants own WHERE own.product_id=p.id AND own.sku NOT LIKE 'ZUMA-TEST-%')"
    : "");

export class CommerceError extends RepositoryError {
  readonly reason: "unavailable" | "stock" | "changed" | "conflict" | "state" | "limit" | "missing";
  constructor(reason: CommerceError["reason"]) {
    super("constraint_violation");
    this.reason = reason;
  }
}
const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const maximum = BigInt("999999999999");
interface OrderRow {
  id: string;
  number: string;
  name: string;
  phone: string;
  email: string;
  address: string;
  city: string;
  notes: string;
  status: "pending" | "confirmed" | "dispatched" | "cancelled";
  reviewedAt: Date | null;
  totalCents: string;
  deliveryCents: string;
  deliveryId: string;
  paymentId: string;
  delivery: DeliveryMethod;
  payment: PaymentMethod;
  createdAt: Date;
}
interface OrderPayment {
  id: string;
  amountCents: string;
  reference: string;
  createdAt: Date;
}
interface OrderEvent {
  kind: string;
  note: string;
  createdAt: Date;
}
export interface AdministrativeOrder extends OrderRow {
  fulfillment?: "payment_review" | "preparing" | "delivered" | null;
  fulfillmentAvailable?: boolean;
  lines: QuotedLine[];
  payments: OrderPayment[];
  events: OrderEvent[];
  paidCents: string;
  revision?: { id: string; acceptedAt: Date | null; agreement: string } | null;
}
export interface InventoryRow {
  id: string;
  sku: string;
  label: string;
  product: string;
  mode: "stock" | "on_request";
  physical: number;
  reserved: number;
  minimum: number;
  available: number;
}
export interface OrderListRow {
  id: string;
  number: string;
  name: string;
  status: OrderRow["status"];
  totalCents: string;
  paidCents: string;
  createdAt: Date;
  reviewedAt: Date | null;
}
const configColumns = `name,whatsapp,contact_email AS "contactEmail",city,checkout_enabled AS "checkoutEnabled",announcement,hero_title AS "heroTitle",hero_text AS "heroText"`;
const deliveryColumns = `id,name,kind,instructions,fee_cents::text AS "feeCents",is_active AS "isActive"`;
const paymentColumns = `id,name,kind,instructions,qr_url AS "qrUrl",is_active AS "isActive"`;
const defaultConfig = {
  name: "Zuma",
  whatsapp: "",
  contactEmail: "",
  city: "Santa Cruz de la Sierra",
  checkoutEnabled: false,
  announcement: "",
  heroTitle: "Tu esencia, a tu manera.",
  heroText: "",
};
const lock = async (c: PoolClient, id: string) => {
  await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,928435))", [id]);
};

export class CommerceRepository {
  private readonly pool: CatalogPool;
  private readonly extended: boolean;
  private readonly launchServicesReady: boolean;
  constructor(pool: CatalogPool, extended = false, launchServicesReady = false) {
    this.pool = pool;
    this.extended = extended;
    this.launchServicesReady = launchServicesReady;
  }
  private async launchStructure(c: PoolClient) {
    const r = await c.query(
      "SELECT to_regclass('zuma.seller_profile') IS NOT NULL AND to_regclass('zuma.order_fulfillment_events') IS NOT NULL AND obj_description(to_regclass('zuma.seller_profile'),'pg_class')='zuma-bolivia-launch-v1' AND obj_description(to_regclass('zuma.order_fulfillment_events'),'pg_class')='zuma-fulfillment-v1' AS ready",
    );
    return r.rows[0]?.ready === true;
  }
  async sellerProfile() {
    return withClient(this.pool, async (c) => {
      if (!(await this.launchStructure(c))) {
        return { available: false, profile: emptySellerProfile };
      }
      const row = (await c.query("SELECT profile FROM zuma.seller_profile WHERE singleton"))
        .rows[0];
      return {
        available: true,
        profile: sellerProfileSchema.parse(row?.profile ?? emptySellerProfile),
      };
    });
  }
  /** Barrera redundante: activar la casilla administrativa nunca basta para abrir ventas. */
  private async requireLaunchReady(c: PoolClient, config: z.infer<typeof shopConfigurationSchema>) {
    if (process.env.ZUMA_ENVIRONMENT === "production" && !this.launchServicesReady) {
      throw new CommerceError("unavailable");
    }
    if (
      process.env.ZUMA_LIVE_SALES_ENABLED !== "true" ||
      !this.extended ||
      !(await this.launchStructure(c))
    ) {
      throw new CommerceError("unavailable");
    }
    const row = (await c.query("SELECT profile FROM zuma.seller_profile WHERE singleton FOR SHARE"))
      .rows[0];
    if (
      sellerRequirements(row?.profile).length ||
      !/^591[0-9]{8}$/.test(config.whatsapp) ||
      !config.contactEmail
    ) {
      throw new CommerceError("missing");
    }
    const ready = (
      await c.query(
        "SELECT EXISTS(SELECT 1 FROM zuma.products p JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id WHERE p.status='published' AND cat.is_active AND b.is_active AND lower(b.name) IN ('ésika','esika','cyzone','l''bel','l’bel') AND p.primary_image_url IS NOT NULL AND EXISTS(SELECT 1 FROM zuma.product_variants v LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.product_id=p.id AND v.is_active AND v.regular_price_cents>0 AND v.acquisition_cost_cents IS NOT NULL AND (v.availability_mode='on_request' OR i.physical-i.reserved>0)) AND NOT EXISTS(SELECT 1 FROM zuma.product_variants v WHERE v.product_id=p.id AND v.sku LIKE 'ZUMA-TEST-%')) AS ready",
      )
    ).rows[0];
    if (!ready?.ready) {
      throw new CommerceError("missing");
    }
  }
  private async pricedLines<
    T extends { variantId: string; unitCents: string; quantity: number; totalCents: string },
  >(c: PoolClient, lines: T[], locking = false, consuming = false) {
    if (!this.extended || demoCheckoutEnabled()) {
      return lines;
    }
    const ids = lines.map((l) => l.variantId),
      campaigns = await loadCampaigns(c, ids, locking ? (consuming ? "update" : "share") : false);
    const rows = (
      await c.query<{ id: string; product_id: string }>(
        "SELECT id,product_id FROM zuma.product_variants WHERE id=ANY($1::uuid[])",
        [ids],
      )
    ).rows;
    return applyPromotions(
      lines,
      new Map(rows.map((r) => [r.id, r.product_id])),
      campaigns.rows,
      campaigns.now,
    );
  }
  private async decorateProducts(c: PoolClient, products: z.infer<typeof shopProductSchema>[]) {
    if (!this.extended || !products.length || demoCheckoutEnabled()) {
      return products;
    }
    const campaigns = await loadCampaigns(
      c,
      products.flatMap((p) => p.variants.map((v) => v.id)),
    );
    return products.map((p) => ({
      ...p,
      variants: p.variants.map((v) => {
        const priced = applyPromotions(
          [{ variantId: v.id, quantity: 1, unitCents: v.regularPriceCents }],
          new Map([[v.id, p.id]]),
          campaigns.rows,
          campaigns.now,
        )[0];
        return {
          ...v,
          sellingPriceCents: priced.totalCents,
          promotionName: priced.promotion?.name ?? "",
        };
      }),
    }));
  }
  private admin<T>(
    access: AdministrationAccess,
    work: (c: PoolClient, actor: AdministratorPrincipal) => Promise<T>,
  ) {
    return requireFreshAdministrator(access).then((actor) =>
      withTransaction(this.pool, async (c) => {
        await lockAdministrativeAuthorization(c, actor);
        return work(c, actor);
      }),
    );
  }
  async configuration() {
    return withClient(this.pool, (c) => this.configurationOn(c));
  }
  private async configurationOn(c: PoolClient, locking = false) {
    const r = await c.query(
      `SELECT ${configColumns} FROM zuma.shop_configuration WHERE singleton${locking ? " FOR SHARE" : ""}`,
    );
    const config = shopConfigurationSchema.parse(r.rows[0] ?? defaultConfig);
    if (demoCheckoutEnabled()) {
      const prepared = (
        await c.query(
          "SELECT EXISTS(SELECT 1 FROM zuma.payment_methods WHERE id=$1 AND NOT is_active AND kind='cash' AND qr_url IS NULL AND name=$3) AND EXISTS(SELECT 1 FROM zuma.delivery_methods WHERE id=$2 AND NOT is_active AND kind='pickup' AND fee_cents=0 AND name=$4) AS ready",
          [DEMO_PAYMENT.id, DEMO_DELIVERY.id, DEMO_PAYMENT.name, DEMO_DELIVERY.name],
        )
      ).rows[0];
      if (!prepared?.ready) {
        throw new CommerceError("unavailable");
      }
    }
    return demoCheckoutEnabled()
      ? {
          ...config,
          whatsapp: "",
          contactEmail: "",
          checkoutEnabled: true,
          announcement: DEMO_LABEL,
        }
      : {
          ...config,
          checkoutEnabled: config.checkoutEnabled && process.env.ZUMA_LIVE_SALES_ENABLED === "true",
        };
  }
  async methods(activeOnly = true) {
    if (demoCheckoutEnabled()) {
      return { delivery: [DEMO_DELIVERY], payment: [DEMO_PAYMENT] };
    }
    return withClient(this.pool, async (c) => ({
      delivery: (
        await c.query(
          `SELECT ${deliveryColumns} FROM zuma.delivery_methods WHERE NOT $1 OR is_active ORDER BY name,id`,
          [activeOnly],
        )
      ).rows.map((r) => deliveryMethodSchema.parse({ ...r, quoteRequired: true })),
      payment: (
        await c.query(
          `SELECT ${paymentColumns} FROM zuma.payment_methods WHERE (NOT $1 OR is_active) AND kind IN ('qr','transfer') ORDER BY name,id`,
          [activeOnly],
        )
      ).rows.map((r) => {
        const method = paymentMethodSchema.parse(r);
        return activeOnly
          ? {
              ...method,
              instructions:
                "Pago disponible después de cotizar y aceptar el envío y confirmar el pedido",
              qrUrl: null,
            }
          : method;
      }),
    }));
  }
  async policies() {
    return withClient(this.pool, (c) => this.policiesOn(c));
  }
  private async policiesOn(c: PoolClient, locking = false) {
    if (demoCheckoutEnabled()) {
      return demoPolicies();
    }
    if (locking) {
      await c.query("SELECT id FROM zuma.policy_documents ORDER BY id FOR SHARE");
    }
    return (
      await c.query(
        `SELECT d.id,d.slug,d.title,d.draft,COALESCE(v.version,0) AS version,v.id AS "versionId",v.title AS "publishedTitle",v.content,v.published_at AS "publishedAt" FROM zuma.policy_documents d LEFT JOIN LATERAL(SELECT id,version,title,content,published_at FROM zuma.policy_versions WHERE document_id=d.id ORDER BY version DESC LIMIT 1)v ON true ORDER BY d.slug`,
      )
    ).rows;
  }
  async policyHistory(documentId: string, page = 1) {
    z.number().int().min(1).max(10000).parse(page);
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query<{ version: number; title: string; content: string; publishedAt: Date }>(
            'SELECT version,title,content,published_at AS "publishedAt" FROM zuma.policy_versions WHERE document_id=$1 ORDER BY version DESC LIMIT 10 OFFSET $2',
            [z.uuid().parse(documentId), (page - 1) * 10],
          )
        ).rows,
    );
  }
  async catalog(value: unknown = {}) {
    const input = z
      .object({
        search: z.string().trim().max(100).default(""),
        category: z.string().max(100).default(""),
        brand: z.string().max(100).default(""),
        sort: z.enum(["relevance", "price_asc", "price_desc", "newest"]).default("relevance"),
        page: z.coerce.number().int().min(1).max(10000).default(1),
        featured: z.boolean().default(false),
        offers: z.boolean().default(false),
        availableOnly: z.boolean().default(false),
        photoPriority: z.boolean().optional(),
      })
      .parse(value);
    const preferPhotos =
      provisionalCatalogEnabled() &&
      !input.search &&
      !["price_asc", "price_desc"].includes(input.sort) &&
      (input.photoPriority ?? input.sort === "relevance");
    const minimumPrice = this.extended
      ? `(SELECT min(LEAST(vv.regular_price_cents,COALESCE((SELECT min(CASE cp.kind WHEN 'special' THEN cp.value ELSE vv.regular_price_cents-(vv.regular_price_cents*cp.value/100) END) FROM zuma.promotions cp WHERE cp.is_active AND cp.starts_at<=now() AND cp.ends_at>now() AND cp.units_consumed<cp.unit_limit AND EXISTS(SELECT 1 FROM zuma.promotion_targets ct WHERE ct.promotion_id=cp.id AND ct.is_active AND (ct.variant_id=vv.id OR ct.product_id=p.id))),vv.regular_price_cents))) FROM zuma.product_variants vv WHERE vv.product_id=p.id AND vv.is_active)`
      : `(SELECT min(regular_price_cents)FROM zuma.product_variants WHERE product_id=p.id AND is_active)`;
    const hasOffer = this.extended
      ? `EXISTS(SELECT 1 FROM zuma.product_variants ov JOIN zuma.promotion_targets ot ON (ot.variant_id=ov.id OR ot.product_id=p.id) JOIN zuma.promotions op ON op.id=ot.promotion_id WHERE ov.product_id=p.id AND ov.is_active AND ot.is_active AND op.is_active AND op.starts_at<=now() AND op.ends_at>now() AND op.units_consumed<op.unit_limit AND (CASE op.kind WHEN 'special' THEN op.value ELSE ov.regular_price_cents-(ov.regular_price_cents*op.value/100) END)<ov.regular_price_cents)`
      : "false";
    return withClient(this.pool, async (c) => {
      const statement = `${preferPhotos ? `WITH verified_photography AS MATERIALIZED (${verifiedPhotoSelection}) ` : ""}SELECT jsonb_build_object('id',p.id,'name',p.name,'slug',p.slug,'description',p.description,'isFeatured',p.is_featured,'brand',CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('id',b.id,'name',b.name,'slug',b.slug) END,'category',jsonb_build_object('id',cat.id,'name',cat.name,'slug',cat.slug),'primaryImage',jsonb_build_object('url',p.primary_image_url,'alt',p.primary_image_alt),'variants',(SELECT jsonb_agg(jsonb_build_object('id',v.id,'sku',v.sku,'label',v.label,'regularPriceCents',v.regular_price_cents::text,'availabilityMode',v.availability_mode,'available',CASE WHEN v.availability_mode='stock' THEN COALESCE(i.physical-i.reserved,0) ELSE NULL END) ORDER BY v.regular_price_cents,v.sku) FROM zuma.product_variants v LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.product_id=p.id AND v.is_active)) AS product,count(*) OVER()::int AS total,
 ${preferPhotos ? "vp.product_id IS NOT NULL" : "false"} AS verified_photo,${preferPhotos ? "vp.family" : "NULL::text"} AS photo_family,${preferPhotos ? "coalesce(vp.clear,false)" : "false"} AS photo_clear
 FROM zuma.products p JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id
 ${preferPhotos ? "LEFT JOIN verified_photography vp ON vp.product_id=p.id" : ""}
 WHERE p.status='published' AND p.primary_image_url IS NOT NULL${publicRestriction()} AND cat.is_active AND (b.id IS NULL OR b.is_active)
 AND EXISTS(SELECT 1 FROM zuma.product_variants v WHERE v.product_id=p.id AND v.is_active)
 AND ($1='' OR strpos(lower(p.name),lower($1))>0 OR strpos(lower(coalesce(b.name,'')),lower($1))>0 OR EXISTS(SELECT 1 FROM zuma.product_variants v WHERE v.product_id=p.id AND strpos(lower(v.sku),lower($1))>0))
 AND ($2='' OR cat.slug=$2) AND ($3='' OR b.slug=$3) AND (NOT $4 OR p.is_featured)
 AND (NOT $7 OR ${hasOffer})
 AND (NOT $8 OR EXISTS(SELECT 1 FROM zuma.product_variants av LEFT JOIN zuma.inventory_balances bi ON bi.variant_id=av.id WHERE av.product_id=p.id AND av.is_active AND (av.availability_mode='on_request' OR coalesce(bi.physical-bi.reserved,0)>0)))
 ORDER BY ${preferPhotos ? "(vp.product_id IS NOT NULL) DESC,coalesce(vp.clear,false) DESC," : ""}CASE WHEN $5='relevance' THEN p.is_featured::int END DESC,
 CASE WHEN $5='price_asc' THEN ${minimumPrice} END ASC,
 CASE WHEN $5='price_desc' THEN ${minimumPrice} END DESC,
 CASE WHEN $5='newest' THEN p.created_at END DESC,p.name,p.id LIMIT 24 OFFSET $6`;
      const values = [
        input.search,
        input.category,
        input.brand,
        input.featured,
        input.sort,
        (input.page - 1) * 24,
        input.offers,
        input.availableOnly,
        ...(preferPhotos ? [verifiedPhotoEvidence] : []),
      ];
      let result = await c.query(statement, values);
      // COUNT OVER no devuelve el total si OFFSET queda fuera del resultado.
      // Reutilizar exactamente los mismos filtros, sin una consulta por producto.
      if (!result.rows.length && input.page > 1) {
        input.page = 1;
        values[5] = 0;
        result = await c.query(statement, values);
      }
      const [categories, brands] = await Promise.all([
        c.query("SELECT id,name,slug FROM zuma.categories WHERE is_active ORDER BY name"),
        c.query("SELECT id,name,slug FROM zuma.brands WHERE is_active ORDER BY name"),
      ]);
      return {
        photography: Object.fromEntries(
          result.rows.map((row) => [
            row.product.id,
            {
              verified: row.verified_photo === true,
              clear: row.photo_clear === true,
              family: typeof row.photo_family === "string" ? row.photo_family : row.product.name,
            },
          ]),
        ),
        products: await this.decorateProducts(
          c,
          result.rows.map((r) => shopProductSchema.parse(r.product)),
        ),
        total: result.rows[0]?.total ?? 0,
        page: input.page,
        categories: categories.rows,
        brands: brands.rows,
      };
    });
  }
  async product(slug: string) {
    const result = await withClient(
      this.pool,
      async (c) =>
        (
          await c.query("SELECT id FROM zuma.products WHERE slug=$1 AND status='published'", [
            z.string().max(100).parse(slug),
          ])
        ).rows[0],
    );
    if (!result) {
      return null;
    }
    return this.productById(result.id);
  }
  private async productById(id: string) {
    return withClient(this.pool, async (c) => {
      const r = (
        await c.query(
          `SELECT p.id,p.name,p.slug,p.description,p.is_featured AS "isFeatured",CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('id',b.id,'name',b.name,'slug',b.slug) END AS brand,jsonb_build_object('id',cat.id,'name',cat.name,'slug',cat.slug) AS category,jsonb_build_object('url',p.primary_image_url,'alt',p.primary_image_alt) AS "primaryImage",(SELECT jsonb_agg(jsonb_build_object('id',v.id,'sku',v.sku,'label',v.label,'regularPriceCents',v.regular_price_cents::text,'availabilityMode',v.availability_mode,'available',CASE WHEN v.availability_mode='stock' THEN coalesce(i.physical-i.reserved,0) ELSE NULL END) ORDER BY v.sku) FROM zuma.product_variants v LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.product_id=p.id AND v.is_active) AS variants FROM zuma.products p JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id WHERE p.id=$1 AND p.status='published' AND cat.is_active AND (b.id IS NULL OR b.is_active) AND p.primary_image_url IS NOT NULL${publicRestriction()}`,
          [id],
        )
      ).rows[0];
      return r && r.variants?.length
        ? (await this.decorateProducts(c, [shopProductSchema.parse(r)]))[0]
        : null;
    });
  }
  async gallery(productId: string) {
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query(
            "SELECT id,object_key AS key,alt,position FROM zuma.product_photos WHERE product_id=$1 AND state='attached' ORDER BY position",
            [z.uuid().parse(productId)],
          )
        ).rows,
    );
  }
  async sitemapProducts() {
    return withClient(this.pool, async (c) => {
      const rows = (
        await c.query<{ slug: string }>(
          `SELECT p.slug FROM zuma.products p JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id WHERE p.status='published' AND p.primary_image_url IS NOT NULL${publicRestriction()} AND cat.is_active AND (b.id IS NULL OR b.is_active) AND EXISTS(SELECT 1 FROM zuma.product_variants v WHERE v.product_id=p.id AND v.is_active) ORDER BY p.slug LIMIT 49991`,
        )
      ).rows;
      if (rows.length > 49990) {
        throw new CommerceError("limit");
      }
      return rows;
    });
  }
  async quote(value: unknown) {
    const input = quoteRequestSchema.parse(value);
    return withClient(this.pool, async (c) => {
      const quote = await this.quoteOn(c, input, false);
      return demoCheckoutEnabled()
        ? quote
        : {
            ...quote,
            payment: {
              ...quote.payment,
              instructions:
                "No realices pagos antes de aceptar el costo y plazo de envío y recibir la confirmación",
              qrUrl: null,
            },
          };
    });
  }
  async cart(value: unknown) {
    const input = cartSchema.parse(value);
    return withClient(this.pool, async (c) => {
      const rows = (
        await c.query(
          `SELECT v.id,p.name,v.label,v.regular_price_cents::text AS price,v.availability_mode AS mode,coalesce(i.physical-i.reserved,0) AS available,p.slug,p.primary_image_url AS image,p.primary_image_alt AS alt FROM zuma.product_variants v JOIN zuma.products p ON p.id=v.product_id JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.id=ANY($1::uuid[]) AND v.is_active AND p.status='published' AND p.primary_image_url IS NOT NULL${publicRestriction()} AND cat.is_active AND (b.id IS NULL OR b.is_active)`,
          [input.map((l) => l.variantId)],
        )
      ).rows;
      const priced = await this.pricedLines(
        c,
        rows.map((r) => ({
          variantId: r.id as string,
          unitCents: r.price as string,
          quantity: input.find((l) => l.variantId === r.id)!.quantity,
          totalCents: (
            BigInt(r.price) * BigInt(input.find((l) => l.variantId === r.id)!.quantity)
          ).toString(),
          discountCents: "0",
        })),
      );
      return input.map((line) => {
        const row = rows.find((r) => r.id === line.variantId);
        return row
          ? {
              ...line,
              name: row.name as string,
              label: row.label as string,
              priceCents:
                priced.find((p) => p.variantId === row.id)?.unitCents ?? (row.price as string),
              totalCents: priced.find((p) => p.variantId === row.id)?.totalCents ?? null,
              discountCents: priced.find((p) => p.variantId === row.id)?.discountCents ?? "0",
              available: row.mode === "stock" ? (row.available as number) : null,
              canBuy: row.mode !== "stock" || row.available >= line.quantity,
              slug: row.slug as string,
              image: row.image as string,
              alt: row.alt as string,
            }
          : {
              ...line,
              name: "Producto no disponible",
              label: "",
              priceCents: null,
              available: 0,
              canBuy: false,
              slug: null,
              image: null,
              alt: null,
            };
      });
    });
  }
  private async quoteOn(
    c: PoolClient,
    input: z.infer<typeof quoteRequestSchema>,
    locking: boolean,
    enabledRequired = true,
    consuming = false,
    shipping?: z.infer<typeof shippingQuotationSchema>,
  ): Promise<ShopQuote> {
    const config = await this.configurationOn(c, locking);
    const demo = demoCheckoutEnabled();
    if (
      demo
        ? input.deliveryId !== DEMO_DELIVERY.id || input.paymentId !== DEMO_PAYMENT.id
        : input.deliveryId === DEMO_DELIVERY.id || input.paymentId === DEMO_PAYMENT.id
    ) {
      throw new CommerceError("unavailable");
    }
    if (enabledRequired && !config.checkoutEnabled) {
      throw new CommerceError("unavailable");
    }
    if (enabledRequired && !demo) {
      await this.requireLaunchReady(c, config);
    }
    let delivery: DeliveryMethod = demo
      ? DEMO_DELIVERY
      : deliveryMethodSchema.parse(
          (
            await c.query(
              `SELECT ${deliveryColumns} FROM zuma.delivery_methods WHERE id=$1 AND is_active${locking ? " FOR SHARE" : ""}`,
              [input.deliveryId],
            )
          ).rows[0],
        );
    if (!demo) {
      if (delivery.kind !== "delivery") {
        throw new CommerceError("unavailable");
      }
      delivery = shipping
        ? { ...delivery, ...shippingQuotationSchema.parse(shipping), quoteRequired: false }
        : { ...delivery, feeCents: "0", quoteRequired: true };
    }
    const payment = demo
      ? DEMO_PAYMENT
      : paymentMethodSchema.parse(
          (
            await c.query(
              `SELECT ${paymentColumns} FROM zuma.payment_methods WHERE id=$1 AND is_active${locking ? " FOR SHARE" : ""}`,
              [input.paymentId],
            )
          ).rows[0],
        );
    if (!demo && !["qr", "transfer"].includes(payment.kind)) {
      throw new CommerceError("unavailable");
    }
    const policies = (await this.policiesOn(c, locking))
      .filter((p) => p.versionId)
      .map((p) => ({
        id: p.versionId as string,
        slug: p.slug as string,
        version: p.version as number,
      }));
    if (policies.length !== 5) {
      throw new CommerceError("unavailable");
    }
    const rows = (
      await c.query(
        `SELECT v.id,p.name,v.label,v.sku,v.regular_price_cents::text AS price,v.availability_mode AS mode,coalesce(i.physical-i.reserved,0) AS available FROM zuma.product_variants v JOIN zuma.products p ON p.id=v.product_id JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.id=ANY($1::uuid[]) AND v.is_active AND p.status='published' AND p.primary_image_url IS NOT NULL${publicRestriction()} AND cat.is_active AND (b.id IS NULL OR b.is_active) ORDER BY v.id ${locking ? "FOR SHARE OF v,p,cat" : ""}`,
        [input.lines.map((l) => l.variantId)],
      )
    ).rows;
    if (rows.length !== input.lines.length) {
      throw new CommerceError("unavailable");
    }
    if (demo && rows.some((r) => !isProvisionalSku(r.sku))) {
      throw new CommerceError("unavailable");
    }
    if (!demo && rows.some((r) => isProvisionalSku(r.sku))) {
      throw new CommerceError("unavailable");
    }
    const baseLines: QuotedLine[] = input.lines
      .map((line) => {
        const row = rows.find((r) => r.id === line.variantId)!;
        if (row.mode === "stock" && row.available < line.quantity) {
          throw new CommerceError("stock");
        }
        const total = BigInt(row.price) * BigInt(line.quantity);
        if (total > maximum) {
          throw new CommerceError("limit");
        }
        return {
          variantId: row.id,
          productName: row.name,
          label: row.label,
          sku: row.sku,
          quantity: line.quantity,
          unitCents: row.price,
          totalCents: total.toString(),
          availabilityMode: row.mode,
        };
      })
      .sort((a, b) => a.variantId.localeCompare(b.variantId));
    const lines = await this.pricedLines(c, baseLines, locking, consuming);
    const subtotal = lines.reduce((n, l) => n + BigInt(l.totalCents), BigInt(0)),
      total = subtotal + BigInt(delivery.feeCents);
    if (total > maximum) {
      throw new CommerceError("limit");
    }
    const quote = {
      lines,
      subtotalCents: subtotal.toString(),
      deliveryCents: delivery.feeCents,
      totalCents: total.toString(),
      delivery,
      payment,
      policies,
    };
    return { ...quote, sha256: sha(quote) };
  }
  async checkout(value: unknown) {
    const input = checkoutSchema.parse(value),
      fingerprint = sha(input);
    const demo = demoCheckoutEnabled();
    if (demo && (sha(input.customer) !== sha(DEMO_CUSTOMER) || input.promotionalConsent)) {
      throw new CommerceError("unavailable");
    }
    if (!demo && (input.country !== "BO" || !input.department)) {
      throw new CommerceError("missing");
    }
    return withTransaction(this.pool, async (c) => {
      await lock(c, input.operationId);
      const prior = (
        await c.query(
          "SELECT id,request_sha256 AS digest FROM zuma.shop_orders WHERE operation_id=$1",
          [input.operationId],
        )
      ).rows[0];
      if (prior) {
        if (prior.digest !== fingerprint) {
          throw new CommerceError("conflict");
        }
        return this.receiptOn(c, prior.id, input.receiptKey);
      }
      const quote = await this.quoteOn(c, input, true);
      if (quote.sha256 !== input.quoteSha256) {
        throw new CommerceError("changed");
      }
      if (quote.delivery.kind === "delivery" && (!input.customer.address || !input.customer.city)) {
        throw new CommerceError("missing");
      }
      const id = randomUUID(),
        number = (demo ? "DEMO-" : "Z-") + id.replaceAll("-", "").slice(0, 16).toUpperCase();
      await c.query(
        `INSERT INTO zuma.shop_orders(id,number,operation_id,request_sha256,receipt_sha256,customer_name,phone,email,address,city,notes,delivery_method_id,payment_method_id,delivery_snapshot,payment_snapshot,subtotal_cents,delivery_cents,total_cents,policy_versions,promotional_consent) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15::jsonb,$16,$17,$18,$19::jsonb,$20)`,
        [
          id,
          number,
          input.operationId,
          fingerprint,
          sha(input.receiptKey),
          input.customer.name,
          input.customer.phone,
          input.customer.email,
          input.customer.address,
          input.customer.city,
          input.customer.notes,
          input.deliveryId,
          input.paymentId,
          JSON.stringify({
            ...quote.delivery,
            ...(!demo ? { country: "BO", department: input.department } : {}),
          }),
          JSON.stringify(quote.payment),
          quote.subtotalCents,
          quote.deliveryCents,
          quote.totalCents,
          JSON.stringify(quote.policies),
          input.promotionalConsent,
        ],
      );
      for (const line of quote.lines) {
        await c.query(
          `INSERT INTO zuma.shop_order_lines(id,order_id,variant_id,product_name,variant_label,sku,availability_mode,quantity,unit_cents,total_cents${this.extended ? ",promotion_snapshot,discount_cents" : ""}) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10${this.extended ? ",$11::jsonb,$12" : ""})`,
          [
            randomUUID(),
            id,
            line.variantId,
            line.productName,
            line.label,
            line.sku,
            line.availabilityMode,
            line.quantity,
            line.unitCents,
            line.totalCents,
            ...(this.extended
              ? [line.promotion ? JSON.stringify(line.promotion) : null, line.discountCents ?? "0"]
              : []),
          ],
        );
      }
      if (this.extended) {
        await c.query(
          "INSERT INTO zuma.consent_events(id,operation_id,order_id,granted,source) VALUES($1,$2,$3,$4,'checkout')",
          [randomUUID(), input.operationId, id, input.promotionalConsent],
        );
      }
      await c.query(
        "INSERT INTO zuma.order_events(id,order_id,operation_id,kind) VALUES($1,$2,$3,'created')",
        [randomUUID(), id, input.operationId],
      );
      if (!demo) {
        await c.query(
          "INSERT INTO zuma.notification_outbox(id,order_id,state,last_error) VALUES($1,$2,'failed','provider_missing')",
          [randomUUID(), id],
        );
      }
      return this.receiptOn(c, id, input.receiptKey);
    });
  }
  async receipt(operationId: string, receiptKey: string) {
    return withClient(this.pool, async (c) => {
      const key = z
        .string()
        .regex(/^[a-f0-9]{64}$/)
        .parse(receiptKey);
      const row = (
        await c.query(
          "SELECT id FROM zuma.shop_orders WHERE operation_id=$1 AND receipt_sha256=$2",
          [z.uuid().parse(operationId), sha(key)],
        )
      ).rows[0];
      if (!row) {
        throw new CommerceError("missing");
      }
      return this.receiptOn(c, row.id, key);
    });
  }
  private async receiptOn(c: PoolClient, id: string, key: string) {
    const order = (
      await c.query(
        `SELECT id,number,status,total_cents::text AS "totalCents",delivery_cents::text AS "deliveryCents",created_at AS "createdAt",payment_snapshot AS payment,delivery_snapshot AS delivery FROM zuma.shop_orders WHERE id=$1 AND receipt_sha256=$2`,
        [id, sha(key)],
      )
    ).rows[0];
    if (!order) {
      throw new CommerceError("missing");
    }
    if (isDemoOrder(order.number) && !demoCheckoutEnabled()) {
      throw new CommerceError("unavailable");
    }
    const lines = (
      await c.query(
        `SELECT variant_id AS "variantId",product_name AS "productName",variant_label AS label,quantity,unit_cents::text AS "unitCents",total_cents::text AS "totalCents" FROM zuma.shop_order_lines WHERE order_id=$1 ORDER BY id`,
        [id],
      )
    ).rows;
    const config = await this.configurationOn(c);
    if (this.extended) {
      const current = await this.orderOn(c, id);
      const canPay = !isDemoOrder(current.number) && paymentAllowed(current);
      return {
        id: current.id,
        number: current.number,
        status: current.status,
        totalCents: current.totalCents,
        deliveryCents: current.deliveryCents,
        createdAt: new Date(current.createdAt).toISOString(),
        payment: canPay
          ? current.payment
          : {
              ...current.payment,
              instructions:
                "No realices pagos. Primero debes aceptar el costo y plazo de entrega y obtener la confirmación del pedido.",
              qrUrl: null,
            },
        delivery: current.delivery,
        lines: current.lines.map((l) => ({
          variantId: l.variantId,
          productName: l.productName,
          label: l.label,
          quantity: l.quantity,
          unitCents: l.unitCents,
          totalCents: l.totalCents,
          discountCents: l.discountCents ?? "0",
        })),
        whatsapp: config.whatsapp,
        stage: commercialStage(current),
        paymentEnabled: canPay,
        revision: current.revision
          ? { id: current.revision.id, accepted: !!current.revision.acceptedAt }
          : null,
      };
    }
    return {
      ...order,
      payment: {
        ...order.payment,
        instructions: "Pago pendiente de confirmación administrativa del importe final",
        qrUrl: null,
      },
      paymentEnabled: false,
      createdAt: new Date(order.createdAt).toISOString(),
      lines,
      whatsapp: config.whatsapp,
    };
  }
  async rateLimit(subject: string, action: "quote" | "checkout" | "receipt") {
    return withClient(this.pool, async (c) => {
      const duration = action === "checkout" ? 900 : 60,
        maximum = action === "checkout" ? 10 : 120;
      const row = (
        await c.query(
          `INSERT INTO zuma.checkout_rate_limits(subject_sha256,action,window_start,hits) VALUES($1,$2,to_timestamp(floor(extract(epoch FROM clock_timestamp())/$3)*$3),1) ON CONFLICT(subject_sha256,action,window_start) DO UPDATE SET hits=zuma.checkout_rate_limits.hits+1 RETURNING hits`,
          [
            z
              .string()
              .regex(/^[a-f0-9]{64}$/)
              .parse(subject),
            action,
            duration,
          ],
        )
      ).rows[0];
      if (row.hits > maximum) {
        throw new CommerceError("limit");
      }
    });
  }
  async inventory(search = "", page = 1) {
    z.string().max(100).parse(search);
    z.number().int().min(1).max(10000).parse(page);
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query<InventoryRow>(
            `SELECT v.id,v.sku,v.label,p.name AS product,v.availability_mode AS mode,coalesce(i.physical,0) AS physical,coalesce(i.reserved,0) AS reserved,coalesce(i.minimum,0) AS minimum,coalesce(i.physical-i.reserved,0) AS available FROM zuma.product_variants v JOIN zuma.products p ON p.id=v.product_id LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE $1='' OR strpos(lower(p.name),lower($1))>0 OR strpos(lower(v.sku),lower($1))>0 OR strpos(lower(v.label),lower($1))>0 ORDER BY p.name,v.sku LIMIT 100 OFFSET $2`,
            [search, (page - 1) * 100],
          )
        ).rows,
    );
  }
  async movements(variantId: string) {
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query(
            `SELECT id,kind,previous_physical AS "previousPhysical",physical,previous_reserved AS "previousReserved",reserved,reason,created_at AS "createdAt" FROM zuma.inventory_movements WHERE variant_id=$1 ORDER BY created_at DESC LIMIT 100`,
            [z.uuid().parse(variantId)],
          )
        ).rows,
    );
  }
  private async balance(c: PoolClient, id: string) {
    await c.query(
      "INSERT INTO zuma.inventory_balances(variant_id) VALUES($1) ON CONFLICT DO NOTHING",
      [id],
    );
    return (
      await c.query(
        "SELECT physical,reserved,minimum FROM zuma.inventory_balances WHERE variant_id=$1 FOR UPDATE",
        [id],
      )
    ).rows[0];
  }
  private async movement(
    c: PoolClient,
    actor: AdministratorPrincipal,
    input: {
      id: string;
      operationId: string;
      requestSha256: string;
      orderId: string | null;
      kind: string;
      physical: number;
      reserved: number;
      reason: string;
      minimum: number;
    },
    previous: { physical: number; reserved: number },
  ) {
    if (
      input.physical < input.reserved ||
      input.physical < 0 ||
      input.reserved < 0 ||
      input.physical > 1000000
    ) {
      throw new CommerceError("stock");
    }
    await c.query(
      "UPDATE zuma.inventory_balances SET physical=$2,reserved=$3,minimum=$4,updated_at=now() WHERE variant_id=$1",
      [input.id, input.physical, input.reserved, input.minimum],
    );
    await c.query(
      "INSERT INTO zuma.inventory_movements(id,operation_id,request_sha256,variant_id,order_id,kind,previous_physical,physical,previous_reserved,reserved,reason,administrator_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
      [
        randomUUID(),
        input.operationId,
        input.requestSha256,
        input.id,
        input.orderId,
        input.kind,
        previous.physical,
        input.physical,
        previous.reserved,
        input.reserved,
        input.reason,
        actor.administratorId,
      ],
    );
  }
  async adjustInventory(access: AdministrationAccess, value: unknown) {
    const input = inventoryAdjustmentSchema.parse(value);
    return this.admin(access, async (c, actor) => {
      await lock(c, input.operationId);
      const prior = (
        await c.query(
          "SELECT request_sha256 AS digest,variant_id FROM zuma.inventory_movements WHERE operation_id=$1",
          [input.operationId],
        )
      ).rows;
      if (prior.length) {
        if (
          prior.length !== 1 ||
          prior[0].digest !== sha(input) ||
          prior[0].variant_id !== input.variantId
        ) {
          throw new CommerceError("conflict");
        }
        return;
      }
      const before = await this.balance(c, input.variantId),
        physical =
          input.kind === "adjustment"
            ? input.quantity
            : before.physical + (input.kind === "entry" ? input.quantity : -input.quantity);
      await this.movement(
        c,
        actor,
        {
          id: input.variantId,
          operationId: input.operationId,
          requestSha256: sha(input),
          orderId: null,
          kind: input.kind,
          physical,
          reserved: before.reserved,
          minimum: input.minimum,
          reason: input.reason,
        },
        before,
      );
    });
  }
  async orders(search = "", page = 1) {
    z.number().int().min(1).max(10000).parse(page);
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query<OrderListRow>(
            `SELECT o.id,o.number,o.customer_name AS name,o.status,${this.extended ? "(COALESCE((SELECT total_cents FROM zuma.order_revisions r WHERE r.id=o.current_revision_id),o.total_cents))" : "o.total_cents"}::text AS "totalCents",o.created_at AS "createdAt",o.reviewed_at AS "reviewedAt",coalesce((SELECT sum(amount_cents)::text FROM zuma.manual_payments p WHERE p.order_id=o.id),'0') AS "paidCents" FROM zuma.shop_orders o WHERE $1='' OR strpos(lower(o.number),lower($1))>0 OR strpos(lower(o.customer_name),lower($1))>0 ORDER BY o.created_at DESC LIMIT 100 OFFSET $2`,
            [z.string().max(100).parse(search), (page - 1) * 100],
          )
        ).rows,
    );
  }
  async customerContacts(page = 1) {
    z.number().int().min(1).max(10000).parse(page);
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query<{
            id: string;
            name: string;
            phone: string;
            email: string;
            city: string;
            count: number;
            createdAt: Date;
            promotionalConsent: boolean;
          }>(
            `SELECT id,customer_name AS name,phone,email,city,count,created_at AS "createdAt",${this.extended ? "COALESCE((SELECT e.granted FROM zuma.consent_events e JOIN zuma.shop_orders own ON own.id=e.order_id WHERE own.phone=latest.phone ORDER BY e.created_at DESC,e.id DESC LIMIT 1),latest.promotional_consent)" : "latest.promotional_consent"} AS "promotionalConsent" FROM (SELECT id,customer_name,phone,email,city,created_at,promotional_consent,count(*) OVER(PARTITION BY phone)::int AS count,row_number() OVER(PARTITION BY phone ORDER BY created_at DESC,id) AS position FROM zuma.shop_orders) latest WHERE position=1 ORDER BY created_at DESC,id LIMIT 100 OFFSET $1`,
            [(page - 1) * 100],
          )
        ).rows,
    );
  }
  async operationStatus(access: AdministrationAccess, value: unknown) {
    const v = z
      .strictObject({
        action: z.enum([
          "inventory",
          "order",
          "payment-confirmation",
          "fulfillment",
          "order-revision",
          "revision-acceptance",
        ]),
        operationId: z.uuid(),
        targetId: z.uuid(),
      })
      .parse(value);
    if (!this.extended && ["order-revision", "revision-acceptance"].includes(v.action)) {
      throw new CommerceError("unavailable");
    }
    return this.admin(access, async (c, actor) => {
      await lock(c, v.operationId);
      const query =
        v.action === "inventory"
          ? "SELECT variant_id AS target,administrator_id AS actor FROM zuma.inventory_movements WHERE operation_id=$1"
          : v.action === "order-revision"
            ? "SELECT order_id AS target,administrator_id AS actor FROM zuma.order_revisions WHERE operation_id=$1"
            : v.action === "order" || v.action === "revision-acceptance"
              ? "SELECT order_id AS target,administrator_id AS actor FROM zuma.order_events WHERE operation_id=$1"
              : v.action === "fulfillment"
                ? "SELECT order_id AS target,administrator_id AS actor FROM zuma.order_fulfillment_events WHERE operation_id=$1"
                : "SELECT order_id AS target,administrator_id AS actor FROM zuma.manual_payments WHERE operation_id=$1";
      const rows = (await c.query(query, [v.operationId])).rows;
      if (rows.some((row) => row.target !== v.targetId || row.actor !== actor.administratorId)) {
        throw new CommerceError("conflict");
      }
      return { applied: rows.length > 0 };
    });
  }
  async order(id: string) {
    return withClient(this.pool, (c) => this.orderOn(c, z.uuid().parse(id)));
  }
  async notificationStatus(orderId: string) {
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query<{
            state: "pending" | "sent" | "failed";
            attempts: number;
            lastError: string | null;
          }>(
            'SELECT state,attempts,last_error AS "lastError" FROM zuma.notification_outbox WHERE order_id=$1',
            [z.uuid().parse(orderId)],
          )
        ).rows[0] ?? null,
    );
  }
  private async orderOn(c: PoolClient, id: string): Promise<AdministrativeOrder> {
    const row = (
      await c.query<OrderRow>(
        `SELECT id,number,customer_name AS name,phone,email,address,city,notes,status,reviewed_at AS "reviewedAt",total_cents::text AS "totalCents",delivery_cents::text AS "deliveryCents",delivery_method_id AS "deliveryId",payment_method_id AS "paymentId",delivery_snapshot AS delivery,payment_snapshot AS payment,created_at AS "createdAt" FROM zuma.shop_orders WHERE id=$1`,
        [id],
      )
    ).rows[0];
    if (!row) {
      throw new CommerceError("missing");
    }
    let lines = (
      await c.query<QuotedLine>(
        `SELECT variant_id AS "variantId",product_name AS "productName",variant_label AS label,sku,availability_mode AS "availabilityMode",quantity,unit_cents::text AS "unitCents",total_cents::text AS "totalCents"${this.extended ? ',promotion_snapshot AS promotion,discount_cents::text AS "discountCents"' : ""} FROM zuma.shop_order_lines WHERE order_id=$1 ORDER BY variant_id`,
        [id],
      )
    ).rows;
    let revision: AdministrativeOrder["revision"] = null;
    if (this.extended) {
      const current = (
        await c.query(
          `SELECT r.id,r.lines,r.total_cents::text AS "totalCents",r.delivery_cents::text AS "deliveryCents",r.delivery_method_id AS "deliveryId",r.payment_method_id AS "paymentId",r.delivery_snapshot AS delivery,r.payment_snapshot AS payment,r.accepted_at AS "acceptedAt",r.agreement FROM zuma.order_revisions r JOIN zuma.shop_orders o ON o.current_revision_id=r.id AND o.id=r.order_id WHERE o.id=$1`,
          [id],
        )
      ).rows[0];
      if (current) {
        lines = z.array(quotedLineSchema).min(1).max(50).parse(current.lines);
        Object.assign(row, {
          totalCents: current.totalCents,
          deliveryCents: current.deliveryCents,
          deliveryId: current.deliveryId,
          paymentId: current.paymentId,
          delivery: deliveryMethodSchema.parse(current.delivery),
          payment: paymentMethodSchema.parse(current.payment),
        });
        revision = { id: current.id, acceptedAt: current.acceptedAt, agreement: current.agreement };
      }
    }
    const events = (
      await c.query<OrderEvent>(
        'SELECT kind,note,created_at AS "createdAt" FROM zuma.order_events WHERE order_id=$1 ORDER BY created_at',
        [id],
      )
    ).rows;
    const payments = (
      await c.query<OrderPayment>(
        'SELECT id,amount_cents::text AS "amountCents",reference,created_at AS "createdAt" FROM zuma.manual_payments WHERE order_id=$1 ORDER BY created_at',
        [id],
      )
    ).rows;
    let fulfillment: AdministrativeOrder["fulfillment"] = null;
    const fulfillmentAvailable = await this.launchStructure(c);
    if (fulfillmentAvailable) {
      const stages = (
        await c.query<OrderEvent>(
          'SELECT kind,note,created_at AS "createdAt" FROM zuma.order_fulfillment_events WHERE order_id=$1 ORDER BY created_at,id',
          [id],
        )
      ).rows;
      events.push(...stages);
      events.sort((a, b) => +new Date(a.createdAt) - +new Date(b.createdAt));
      fulfillment = (stages.at(-1)?.kind as AdministrativeOrder["fulfillment"]) ?? null;
    }
    return {
      ...row,
      lines,
      events,
      payments,
      fulfillment,
      fulfillmentAvailable,
      paidCents: payments.reduce((n, p) => n + BigInt(p.amountCents), BigInt(0)).toString(),
      ...(this.extended ? { revision } : {}),
    };
  }
  async reviseOrder(access: AdministrationAccess, value: unknown) {
    if (demoCheckoutEnabled()) {
      throw new CommerceError("unavailable");
    }
    if (!this.extended) {
      throw new CommerceError("unavailable");
    }
    const v = revisionSchema.parse(value),
      digest = sha(v);
    return this.admin(access, async (c, actor) => {
      await lock(c, v.operationId);
      await c.query("SELECT id FROM zuma.shop_orders WHERE id=$1 FOR UPDATE", [v.orderId]);
      const previous = (
        await c.query(
          "SELECT id,order_id,request_sha256 FROM zuma.order_revisions WHERE operation_id=$1",
          [v.operationId],
        )
      ).rows[0];
      if (previous) {
        if (previous.order_id !== v.orderId || previous.request_sha256 !== digest) {
          throw new CommerceError("conflict");
        }
        return { id: previous.id };
      }
      const order = await this.orderOn(c, v.orderId);
      if (order.status !== "pending") {
        throw new CommerceError("state");
      }
      if (!v.shipping) {
        throw new CommerceError("missing");
      }
      const quote = await this.quoteOn(c, v, true, false, false, v.shipping);
      quote.delivery = {
        ...quote.delivery,
        ...(order.delivery.country
          ? { country: order.delivery.country, department: order.delivery.department }
          : {}),
      };
      if (BigInt(order.paidCents) > BigInt(quote.totalCents)) {
        throw new CommerceError("state");
      }
      const id = randomUUID();
      await c.query(
        "INSERT INTO zuma.order_revisions(id,order_id,operation_id,request_sha256,lines,delivery_method_id,payment_method_id,delivery_snapshot,payment_snapshot,subtotal_cents,delivery_cents,total_cents,reason,administrator_id) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14)",
        [
          id,
          v.orderId,
          v.operationId,
          digest,
          JSON.stringify(quote.lines),
          v.deliveryId,
          v.paymentId,
          JSON.stringify(quote.delivery),
          JSON.stringify(quote.payment),
          quote.subtotalCents,
          quote.deliveryCents,
          quote.totalCents,
          v.reason,
          actor.administratorId,
        ],
      );
      await c.query(
        "UPDATE zuma.shop_orders SET current_revision_id=$2,updated_at=now() WHERE id=$1",
        [v.orderId, id],
      );
      await c.query(
        "INSERT INTO zuma.order_events(id,order_id,operation_id,request_sha256,kind,note,administrator_id) VALUES($1,$2,$3,$4,'note','Nueva revisión pendiente de aceptación',$5)",
        [randomUUID(), v.orderId, v.operationId, digest, actor.administratorId],
      );
      return { id };
    });
  }
  async acceptRevision(access: AdministrationAccess, value: unknown) {
    if (demoCheckoutEnabled()) {
      throw new CommerceError("unavailable");
    }
    if (!this.extended) {
      throw new CommerceError("unavailable");
    }
    const v = revisionAcceptanceSchema.parse(value);
    return this.admin(access, async (c, actor) => {
      await lock(c, v.operationId);
      await c.query("SELECT id FROM zuma.shop_orders WHERE id=$1 FOR UPDATE", [v.orderId]);
      const previous = (
        await c.query("SELECT request_sha256 FROM zuma.order_events WHERE operation_id=$1", [
          v.operationId,
        ])
      ).rows[0];
      if (previous) {
        if (previous.request_sha256 !== sha(v)) {
          throw new CommerceError("conflict");
        }
        return;
      }
      const order = await this.orderOn(c, v.orderId);
      if (order.status !== "pending" || order.revision?.id !== v.revisionId) {
        throw new CommerceError("state");
      }
      if (!order.revision.acceptedAt) {
        await c.query(
          "UPDATE zuma.order_revisions SET accepted_at=now(),accepted_by='administrator',agreement=$2 WHERE id=$1",
          [v.revisionId, v.agreement],
        );
        await c.query(
          "INSERT INTO zuma.order_events(id,order_id,operation_id,request_sha256,kind,note,administrator_id) VALUES($1,$2,$3,$4,'note','Aceptación de revisión comunicada por el cliente',$5)",
          [randomUUID(), v.orderId, v.operationId, sha(v), actor.administratorId],
        );
      }
    });
  }
  async revisionHistory(orderId: string, page = 1) {
    if (!this.extended) {
      return [];
    }
    const id = z.uuid().parse(orderId);
    z.number().int().min(1).max(10000).parse(page);
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query(
            'SELECT id,reason,total_cents::text AS total,accepted_at AS "acceptedAt",accepted_by AS "acceptedBy",agreement,created_at AS "createdAt" FROM zuma.order_revisions WHERE order_id=$1 ORDER BY created_at DESC,id LIMIT 20 OFFSET $2',
            [id, (page - 1) * 20],
          )
        ).rows,
    );
  }
  private async provedOrder(c: PoolClient, operationId: string, key: string) {
    const row = (
      await c.query(
        "SELECT id,status,current_revision_id FROM zuma.shop_orders WHERE operation_id=$1 AND receipt_sha256=$2 FOR UPDATE",
        [operationId, sha(key)],
      )
    ).rows[0];
    if (!row) {
      throw new CommerceError("missing");
    }
    return row;
  }
  async customerAcceptRevision(value: unknown) {
    if (demoCheckoutEnabled()) {
      throw new CommerceError("unavailable");
    }
    if (!this.extended) {
      throw new CommerceError("unavailable");
    }
    const v = customerRevisionSchema.parse(value);
    return withTransaction(this.pool, async (c) => {
      const order = await this.provedOrder(c, v.operationId, v.receiptKey);
      if (order.status !== "pending" || order.current_revision_id !== v.revisionId) {
        throw new CommerceError("state");
      }
      const changed = await c.query(
        "UPDATE zuma.order_revisions SET accepted_at=now(),accepted_by='customer',agreement='Importe revisado y aceptado desde la constancia' WHERE id=$1 AND accepted_at IS NULL",
        [v.revisionId],
      );
      if (changed.rowCount) {
        await c.query(
          "INSERT INTO zuma.order_events(id,order_id,operation_id,kind,note) VALUES($1,$2,$3,'note','El cliente aceptó la revisión desde su constancia')",
          [randomUUID(), order.id, randomUUID()],
        );
      }
      return this.receiptOn(c, order.id, v.receiptKey);
    });
  }
  async requestPrivacy(value: unknown) {
    if (demoCheckoutEnabled()) {
      throw new CommerceError("unavailable");
    }
    if (!this.extended) {
      throw new CommerceError("unavailable");
    }
    const v = privacyRequestSchema.parse(value);
    return withTransaction(this.pool, async (c) => {
      await lock(c, v.requestOperationId);
      const order = await this.provedOrder(c, v.operationId, v.receiptKey);
      return this.recordPrivacyOn(c, order.id, v.requestOperationId, v.kind, v.request, "receipt");
    });
  }
  private async recordPrivacyOn(
    c: PoolClient,
    orderId: string,
    operationId: string,
    kind: string,
    request: string,
    source: "receipt" | "administrator",
  ) {
    const prior = (
      await c.query(
        "SELECT order_id,kind,request FROM zuma.privacy_requests WHERE operation_id=$1",
        [operationId],
      )
    ).rows[0];
    if (prior) {
      if (prior.order_id !== orderId || prior.kind !== kind || prior.request !== request) {
        throw new CommerceError("conflict");
      }
      return false;
    }
    await c.query(
      "INSERT INTO zuma.privacy_requests(id,operation_id,order_id,kind,request) VALUES($1,$2,$3,$4,$5)",
      [randomUUID(), operationId, orderId, kind, request],
    );
    if (kind === "withdrawal") {
      await c.query(
        "INSERT INTO zuma.consent_events(id,operation_id,order_id,granted,source) VALUES($1,$2,$3,false,$4)",
        [randomUUID(), operationId, orderId, source],
      );
    }
    return true;
  }
  async recordAdministrativePrivacy(access: AdministrationAccess, value: unknown) {
    if (!this.extended) {
      throw new CommerceError("unavailable");
    }
    const v = administrativePrivacySchema.parse(value);
    return this.admin(access, async (c, actor) => {
      await lock(c, v.operationId);
      const order = (
        await c.query("SELECT id FROM zuma.shop_orders WHERE id=$1 FOR UPDATE", [v.orderId])
      ).rows[0];
      if (!order) {
        throw new CommerceError("missing");
      }
      if (
        await this.recordPrivacyOn(c, v.orderId, v.operationId, v.kind, v.request, "administrator")
      ) {
        await c.query(
          "INSERT INTO zuma.order_events(id,order_id,operation_id,request_sha256,kind,note,administrator_id) VALUES($1,$2,$3,$4,'note','Solicitud de privacidad comunicada al administrador',$5)",
          [randomUUID(), v.orderId, v.operationId, sha(v), actor.administratorId],
        );
      }
    });
  }
  async privacyRequests(page = 1) {
    if (!this.extended) {
      return [];
    }
    z.number().int().min(1).max(10000).parse(page);
    return withClient(
      this.pool,
      async (c) =>
        (
          await c.query(
            'SELECT r.id,r.order_id AS "orderId",o.number,r.kind,r.request,r.resolution,r.resolved_at AS "resolvedAt",r.created_at AS "createdAt" FROM zuma.privacy_requests r JOIN zuma.shop_orders o ON o.id=r.order_id ORDER BY r.resolved_at NULLS FIRST,r.created_at DESC LIMIT 100 OFFSET $1',
            [(page - 1) * 100],
          )
        ).rows,
    );
  }
  async resolvePrivacy(access: AdministrationAccess, value: unknown) {
    if (!this.extended) {
      throw new CommerceError("unavailable");
    }
    const v = privacyResolutionSchema.parse(value);
    return this.admin(access, async (c, actor) => {
      await lock(c, v.operationId);
      const previous = (
        await c.query("SELECT request_sha256 FROM zuma.order_events WHERE operation_id=$1", [
          v.operationId,
        ])
      ).rows[0];
      if (previous) {
        if (previous.request_sha256 !== sha(v)) {
          throw new CommerceError("conflict");
        }
        return;
      }
      const request = (
        await c.query(
          "SELECT order_id,resolved_at FROM zuma.privacy_requests WHERE id=$1 FOR UPDATE",
          [v.id],
        )
      ).rows[0];
      if (!request || request.resolved_at) {
        throw new CommerceError("state");
      }
      await c.query(
        "UPDATE zuma.privacy_requests SET resolution=$2,resolved_at=now(),administrator_id=$3 WHERE id=$1",
        [v.id, v.resolution, actor.administratorId],
      );
      await c.query(
        "INSERT INTO zuma.order_events(id,order_id,operation_id,request_sha256,kind,note,administrator_id) VALUES($1,$2,$3,$4,'note','Solicitud de privacidad atendida',$5)",
        [randomUUID(), request.order_id, v.operationId, sha(v), actor.administratorId],
      );
    });
  }
  async orderAction(access: AdministrationAccess, value: unknown) {
    const input = orderActionSchema.parse(value);
    return this.admin(access, async (c, actor) => {
      await lock(c, input.operationId);
      await c.query("SELECT id FROM zuma.shop_orders WHERE id=$1 FOR UPDATE", [input.orderId]);
      const order = await this.orderOn(c, input.orderId),
        kind = (
          {
            review: "reviewed",
            confirm: "confirmed",
            cancel: "cancelled",
            dispatch: "dispatched",
            note: "note",
          } as const
        )[input.action];
      const demo = isDemoOrder(order.number);
      if (
        demoCheckoutEnabled() !== demo ||
        (demo &&
          (order.paymentId !== DEMO_PAYMENT.id ||
            order.deliveryId !== DEMO_DELIVERY.id ||
            order.lines.some((l) => !isProvisionalSku(l.sku)) ||
            input.action === "dispatch"))
      ) {
        throw new CommerceError("unavailable");
      }
      const prior = (
        await c.query("SELECT order_id,kind,note FROM zuma.order_events WHERE operation_id=$1", [
          input.operationId,
        ])
      ).rows[0];
      if (prior) {
        if (prior.order_id !== input.orderId || prior.kind !== kind || prior.note !== input.note) {
          throw new CommerceError("conflict");
        }
        return order;
      }
      if (input.action === "confirm") {
        if (order.status !== "pending") {
          throw new CommerceError("state");
        }
        if (order.revision && !order.revision.acceptedAt) {
          throw new CommerceError("changed");
        }
        if (!demo && !shippingAccepted(order)) {
          throw new CommerceError("changed");
        }
        const quote = await this.quoteOn(
          c,
          {
            lines: cartSchema.parse(
              order.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
            ),
            deliveryId: order.deliveryId,
            paymentId: order.paymentId,
          },
          true,
          false,
          true,
          !demo ? { feeCents: order.deliveryCents, leadTime: order.delivery.leadTime! } : undefined,
        );
        if (
          quote.totalCents !== order.totalCents ||
          quote.lines.some((l) => {
            const old = order.lines.find((r) => r.variantId === l.variantId);
            return (
              !old ||
              old.unitCents !== l.unitCents ||
              old.totalCents !== l.totalCents ||
              old.availabilityMode !== l.availabilityMode ||
              sha(old.promotion ? promotionSnapshotSchema.parse(old.promotion) : null) !==
                sha(l.promotion ?? null)
            );
          })
        ) {
          throw new CommerceError("changed");
        }
        if (this.extended && !demo) {
          await consumePromotions(c, input.orderId, quote.lines);
        }
      }
      if (
        (input.action === "cancel" && !["pending", "confirmed"].includes(order.status)) ||
        (input.action === "dispatch" && order.status !== "confirmed")
      ) {
        throw new CommerceError("state");
      }
      if (!demo && input.action === "dispatch" && order.paidCents !== order.totalCents) {
        throw new CommerceError("state");
      }
      if (!demo && this.extended && input.action === "cancel" && order.status === "confirmed") {
        await releasePromotions(c, input.orderId);
      }
      if (
        !demo &&
        (input.action === "confirm" ||
          input.action === "dispatch" ||
          (input.action === "cancel" && order.status === "confirmed"))
      ) {
        for (const line of order.lines
          .filter((l) => l.availabilityMode === "stock")
          .sort((a, b) => a.variantId.localeCompare(b.variantId))) {
          const before = await this.balance(c, line.variantId);
          const reserve = input.action === "confirm",
            dispatch = input.action === "dispatch";
          await this.movement(
            c,
            actor,
            {
              id: line.variantId,
              operationId: input.operationId,
              requestSha256: sha(input),
              orderId: input.orderId,
              kind: reserve ? "reserve" : dispatch ? "dispatch" : "release",
              physical: before.physical - (dispatch ? line.quantity : 0),
              reserved: before.reserved + (reserve ? line.quantity : -line.quantity),
              minimum: before.minimum,
              reason: input.note,
            },
            before,
          );
        }
      }
      if (input.action === "review") {
        await c.query(
          "UPDATE zuma.shop_orders SET reviewed_at=now(),updated_at=now() WHERE id=$1",
          [input.orderId],
        );
      } else if (input.action !== "note") {
        await c.query("UPDATE zuma.shop_orders SET status=$2,updated_at=now() WHERE id=$1", [
          input.orderId,
          kind,
        ]);
      }
      await c.query(
        "INSERT INTO zuma.order_events(id,order_id,operation_id,kind,note,administrator_id) VALUES($1,$2,$3,$4,$5,$6)",
        [randomUUID(), input.orderId, input.operationId, kind, input.note, actor.administratorId],
      );
      return this.orderOn(c, input.orderId);
    });
  }
  async confirmPayment(access: AdministrationAccess, value: unknown) {
    if (demoCheckoutEnabled()) {
      throw new CommerceError("unavailable");
    }
    const input = paymentConfirmationSchema.parse(value);
    return this.admin(access, async (c, actor) => {
      await lock(c, input.operationId);
      await c.query("SELECT id FROM zuma.shop_orders WHERE id=$1 FOR UPDATE", [input.orderId]);
      const order = await this.orderOn(c, input.orderId);
      if (isDemoOrder(order.number)) {
        throw new CommerceError("unavailable");
      }
      const old = (
        await c.query(
          "SELECT order_id,method_id,amount_cents::text AS amount,reference FROM zuma.manual_payments WHERE operation_id=$1",
          [input.operationId],
        )
      ).rows[0];
      if (old) {
        if (
          old.order_id !== input.orderId ||
          old.method_id !== input.methodId ||
          old.amount !== input.amountCents ||
          old.reference !== input.reference
        ) {
          throw new CommerceError("conflict");
        }
        return order;
      }
      if (
        !paymentAllowed(order) ||
        input.methodId !== order.paymentId ||
        !["qr", "transfer"].includes(order.payment.kind) ||
        BigInt(order.paidCents) + BigInt(input.amountCents) > BigInt(order.totalCents)
      ) {
        throw new CommerceError("state");
      }
      // Un mismo comprobante no puede abonarse a dos pedidos; serializa también referencias.
      // El bloqueo se adquiere antes de volver a comprobar para impedir una carrera entre pedidos.
      await lock(c, "payment-reference:" + sha(input.reference));
      if (
        (await c.query("SELECT id FROM zuma.manual_payments WHERE reference=$1", [input.reference]))
          .rows.length
      ) {
        throw new CommerceError("conflict");
      }
      await c.query(
        "INSERT INTO zuma.manual_payments(id,operation_id,order_id,method_id,amount_cents,reference,administrator_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [
          randomUUID(),
          input.operationId,
          input.orderId,
          input.methodId,
          input.amountCents,
          input.reference,
          actor.administratorId,
        ],
      );
      await c.query(
        "INSERT INTO zuma.order_events(id,order_id,operation_id,kind,note,administrator_id) VALUES($1,$2,$3,'payment','Pago manual verificado',$4)",
        [randomUUID(), input.orderId, input.operationId, actor.administratorId],
      );
      return this.orderOn(c, input.orderId);
    });
  }
  async fulfillmentAction(access: AdministrationAccess, value: unknown) {
    if (demoCheckoutEnabled()) {
      throw new CommerceError("unavailable");
    }
    const v = fulfillmentActionSchema.parse(value),
      digest = sha(v);
    return this.admin(access, async (c, actor) => {
      if (!(await this.launchStructure(c))) {
        throw new CommerceError("unavailable");
      }
      await lock(c, v.operationId);
      await c.query("SELECT id FROM zuma.shop_orders WHERE id=$1 FOR UPDATE", [v.orderId]);
      const old = (
        await c.query(
          "SELECT request_sha256,administrator_id FROM zuma.order_fulfillment_events WHERE operation_id=$1",
          [v.operationId],
        )
      ).rows[0];
      if (old) {
        if (old.request_sha256 !== digest || old.administrator_id !== actor.administratorId) {
          throw new CommerceError("conflict");
        }
        return;
      }
      const order = await this.orderOn(c, v.orderId);
      if (isDemoOrder(order.number)) {
        throw new CommerceError("unavailable");
      }
      if (
        v.action === "payment_review"
          ? !paymentAllowed(order) || BigInt(order.paidCents) >= BigInt(order.totalCents)
          : v.action === "preparing"
            ? order.status !== "confirmed" ||
              order.paidCents !== order.totalCents ||
              order.fulfillment === "preparing"
            : order.status !== "dispatched" || order.fulfillment === "delivered"
      ) {
        throw new CommerceError("state");
      }
      await c.query(
        "INSERT INTO zuma.order_fulfillment_events(id,operation_id,order_id,administrator_id,kind,note,request_sha256) VALUES($1,$2,$3,$4,$5,$6,$7)",
        [randomUUID(), v.operationId, v.orderId, actor.administratorId, v.action, v.note, digest],
      );
    });
  }
  async saveSettings(
    access: AdministrationAccess,
    kind: "configuration" | "delivery" | "payment" | "policy" | "seller",
    value: unknown,
  ) {
    if (demoCheckoutEnabled()) {
      throw new CommerceError("unavailable");
    }
    return this.admin(access, async (c, actor) => {
      if (kind === "configuration") {
        const v = shopConfigurationSchema.parse(value);
        if (v.checkoutEnabled) {
          await this.requireLaunchReady(c, v);
          const methods = await c.query(
            "SELECT EXISTS(SELECT 1 FROM zuma.delivery_methods WHERE is_active AND kind='delivery') AND EXISTS(SELECT 1 FROM zuma.payment_methods WHERE is_active AND kind IN ('qr','transfer')) AND NOT EXISTS(SELECT 1 FROM zuma.payment_methods WHERE is_active AND kind NOT IN ('qr','transfer')) AS ready",
          );
          if (
            !methods.rows[0].ready ||
            (await this.policiesOn(c)).filter((p) => p.versionId).length !== 5
          ) {
            throw new CommerceError("missing");
          }
        }
        await c.query(
          "INSERT INTO zuma.shop_configuration(singleton,name,whatsapp,contact_email,city,checkout_enabled,announcement,hero_title,hero_text) VALUES(true,$1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(singleton) DO UPDATE SET name=$1,whatsapp=$2,contact_email=$3,city=$4,checkout_enabled=$5,announcement=$6,hero_title=$7,hero_text=$8,updated_at=now()",
          [
            v.name,
            v.whatsapp,
            v.contactEmail,
            v.city,
            v.checkoutEnabled,
            v.announcement,
            v.heroTitle,
            v.heroText,
          ],
        );
      } else if (kind === "delivery") {
        const v = deliveryMethodSchema.parse(value);
        await c.query(
          "INSERT INTO zuma.delivery_methods(id,name,kind,instructions,fee_cents,is_active) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET name=$2,kind=$3,instructions=$4,fee_cents=$5,is_active=$6,updated_at=now()",
          [v.id, v.name, v.kind, v.instructions, v.feeCents, v.isActive],
        );
      } else if (kind === "payment") {
        const v = paymentMethodSchema.parse(value);
        if (!["qr", "transfer"].includes(v.kind)) {
          throw new CommerceError("unavailable");
        }
        await c.query(
          "INSERT INTO zuma.payment_methods(id,name,kind,instructions,qr_url,is_active) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET name=$2,kind=$3,instructions=$4,qr_url=$5,is_active=$6,updated_at=now()",
          [v.id, v.name, v.kind, v.instructions, v.qrUrl, v.isActive],
        );
      } else if (kind === "seller") {
        const v = sellerProfileSchema.parse(value);
        if (!(await this.launchStructure(c))) {
          throw new CommerceError("unavailable");
        }
        await c.query(
          "INSERT INTO zuma.seller_profile(singleton,profile,administrator_id) VALUES(true,$1::jsonb,$2) ON CONFLICT(singleton) DO UPDATE SET profile=$1::jsonb,administrator_id=$2,updated_at=now()",
          [JSON.stringify(v), actor.administratorId],
        );
        // Cambiar la identidad o las constancias exige una nueva activación expresa.
        await c.query(
          "UPDATE zuma.shop_configuration SET checkout_enabled=false,updated_at=now() WHERE singleton",
        );
      } else {
        const v = policyDraftSchema.parse(value);
        await lock(c, v.id);
        const prior = (
          await c.query(
            "SELECT kind,request_sha256 AS digest FROM zuma.order_events WHERE operation_id=$1",
            [v.operationId],
          )
        ).rows[0];
        if (prior) {
          if (prior.kind !== "policy" || prior.digest !== sha(v)) {
            throw new CommerceError("conflict");
          }
          return;
        }
        const document = (
          await c.query("SELECT slug FROM zuma.policy_documents WHERE id=$1 FOR UPDATE", [v.id])
        ).rows[0];
        if (document && document.slug !== v.slug) {
          throw new CommerceError("conflict");
        }
        await c.query(
          "INSERT INTO zuma.policy_documents(id,slug,title,draft) VALUES($1,$2,$3,$4) ON CONFLICT(id) DO UPDATE SET title=$3,draft=$4,updated_at=now()",
          [v.id, v.slug, v.title, v.content],
        );
        if (v.publish) {
          const latest = (
            await c.query(
              "SELECT version,title,content FROM zuma.policy_versions WHERE document_id=$1 ORDER BY version DESC LIMIT 1",
              [v.id],
            )
          ).rows[0];
          if (!latest || latest.title !== v.title || latest.content !== v.content) {
            await c.query(
              "INSERT INTO zuma.policy_versions(id,document_id,version,title,content,administrator_id) VALUES($1,$2,$3,$4,$5,$6)",
              [
                randomUUID(),
                v.id,
                (latest?.version ?? 0) + 1,
                v.title,
                v.content,
                actor.administratorId,
              ],
            );
          }
        }
        await c.query(
          "INSERT INTO zuma.order_events(id,operation_id,kind,note,administrator_id,request_sha256) VALUES($1,$2,'policy',$3,$4,$5)",
          [
            randomUUID(),
            v.operationId,
            v.publish ? "Publicación de política" : "Borrador de política",
            actor.administratorId,
            sha(v),
          ],
        );
      }
      if (kind !== "policy") {
        await c.query(
          "INSERT INTO zuma.order_events(id,operation_id,kind,note,administrator_id) VALUES($1,$2,'configuration',$3,$4)",
          [randomUUID(), randomUUID(), "Configuración: " + kind, actor.administratorId],
        );
      }
    });
  }
}
