import "server-only";
import { createHash, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { z } from "zod";
import { withClient, withTransaction, RepositoryError, type CatalogPool } from "./database.ts";
import { lockAdministrativeAuthorization } from "./administration.ts";
import { requireFreshAdministrator } from "../services/auth/authorization.ts";
import type { AdministrationAccess, AdministratorPrincipal } from "../types/administration.ts";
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
} from "../schemas/commerce.ts";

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
  lines: QuotedLine[];
  payments: OrderPayment[];
  events: OrderEvent[];
  paidCents: string;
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
  constructor(pool: CatalogPool) {
    this.pool = pool;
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
    return shopConfigurationSchema.parse(r.rows[0] ?? defaultConfig);
  }
  async methods(activeOnly = true) {
    return withClient(this.pool, async (c) => ({
      delivery: (
        await c.query(
          `SELECT ${deliveryColumns} FROM zuma.delivery_methods WHERE NOT $1 OR is_active ORDER BY name,id`,
          [activeOnly],
        )
      ).rows.map((r) => deliveryMethodSchema.parse(r)),
      payment: (
        await c.query(
          `SELECT ${paymentColumns} FROM zuma.payment_methods WHERE NOT $1 OR is_active ORDER BY name,id`,
          [activeOnly],
        )
      ).rows.map((r) => paymentMethodSchema.parse(r)),
    }));
  }
  async policies() {
    return withClient(this.pool, (c) => this.policiesOn(c));
  }
  private async policiesOn(c: PoolClient, locking = false) {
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
      })
      .parse(value);
    return withClient(this.pool, async (c) => {
      const result = await c.query(
        `SELECT jsonb_build_object('id',p.id,'name',p.name,'slug',p.slug,'description',p.description,'isFeatured',p.is_featured,'brand',CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('id',b.id,'name',b.name,'slug',b.slug) END,'category',jsonb_build_object('id',cat.id,'name',cat.name,'slug',cat.slug),'primaryImage',jsonb_build_object('url',p.primary_image_url,'alt',p.primary_image_alt),'variants',(SELECT jsonb_agg(jsonb_build_object('id',v.id,'sku',v.sku,'label',v.label,'regularPriceCents',v.regular_price_cents::text,'availabilityMode',v.availability_mode,'available',CASE WHEN v.availability_mode='stock' THEN COALESCE(i.physical-i.reserved,0) ELSE NULL END) ORDER BY v.regular_price_cents,v.sku) FROM zuma.product_variants v LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.product_id=p.id AND v.is_active)) AS product,count(*) OVER()::int AS total
 FROM zuma.products p JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id
 WHERE p.status='published' AND p.primary_image_url IS NOT NULL AND cat.is_active AND (b.id IS NULL OR b.is_active)
 AND EXISTS(SELECT 1 FROM zuma.product_variants v WHERE v.product_id=p.id AND v.is_active)
 AND ($1='' OR strpos(lower(p.name),lower($1))>0 OR strpos(lower(coalesce(b.name,'')),lower($1))>0 OR EXISTS(SELECT 1 FROM zuma.product_variants v WHERE v.product_id=p.id AND strpos(lower(v.sku),lower($1))>0))
 AND ($2='' OR cat.slug=$2) AND ($3='' OR b.slug=$3) AND (NOT $4 OR p.is_featured)
 ORDER BY CASE WHEN $5='relevance' THEN p.is_featured::int END DESC,
 CASE WHEN $5='price_asc' THEN(SELECT min(regular_price_cents)FROM zuma.product_variants WHERE product_id=p.id AND is_active)END ASC,
 CASE WHEN $5='price_desc' THEN(SELECT min(regular_price_cents)FROM zuma.product_variants WHERE product_id=p.id AND is_active)END DESC,
 CASE WHEN $5='newest' THEN p.created_at END DESC,p.name,p.id LIMIT 24 OFFSET $6`,
        [
          input.search,
          input.category,
          input.brand,
          input.featured,
          input.sort,
          (input.page - 1) * 24,
        ],
      );
      const [categories, brands] = await Promise.all([
        c.query("SELECT id,name,slug FROM zuma.categories WHERE is_active ORDER BY name"),
        c.query("SELECT id,name,slug FROM zuma.brands WHERE is_active ORDER BY name"),
      ]);
      return {
        products: result.rows.map((r) => shopProductSchema.parse(r.product)),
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
          `SELECT p.id,p.name,p.slug,p.description,p.is_featured AS "isFeatured",CASE WHEN b.id IS NULL THEN NULL ELSE jsonb_build_object('id',b.id,'name',b.name,'slug',b.slug) END AS brand,jsonb_build_object('id',cat.id,'name',cat.name,'slug',cat.slug) AS category,jsonb_build_object('url',p.primary_image_url,'alt',p.primary_image_alt) AS "primaryImage",(SELECT jsonb_agg(jsonb_build_object('id',v.id,'sku',v.sku,'label',v.label,'regularPriceCents',v.regular_price_cents::text,'availabilityMode',v.availability_mode,'available',CASE WHEN v.availability_mode='stock' THEN coalesce(i.physical-i.reserved,0) ELSE NULL END) ORDER BY v.sku) FROM zuma.product_variants v LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.product_id=p.id AND v.is_active) AS variants FROM zuma.products p JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id WHERE p.id=$1 AND p.status='published' AND cat.is_active AND (b.id IS NULL OR b.is_active) AND p.primary_image_url IS NOT NULL`,
          [id],
        )
      ).rows[0];
      return r && r.variants?.length ? shopProductSchema.parse(r) : null;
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
  async quote(value: unknown) {
    const input = quoteRequestSchema.parse(value);
    return withClient(this.pool, (c) => this.quoteOn(c, input, false));
  }
  async cart(value: unknown) {
    const input = cartSchema.parse(value);
    return withClient(this.pool, async (c) => {
      const rows = (
        await c.query(
          `SELECT v.id,p.name,v.label,v.regular_price_cents::text AS price,v.availability_mode AS mode,coalesce(i.physical-i.reserved,0) AS available,p.slug,p.primary_image_url AS image,p.primary_image_alt AS alt FROM zuma.product_variants v JOIN zuma.products p ON p.id=v.product_id JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.id=ANY($1::uuid[]) AND v.is_active AND p.status='published' AND p.primary_image_url IS NOT NULL AND cat.is_active AND (b.id IS NULL OR b.is_active)`,
          [input.map((l) => l.variantId)],
        )
      ).rows;
      return input.map((line) => {
        const row = rows.find((r) => r.id === line.variantId);
        return row
          ? {
              ...line,
              name: row.name as string,
              label: row.label as string,
              priceCents: row.price as string,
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
  ): Promise<ShopQuote> {
    const config = await this.configurationOn(c, locking);
    if (enabledRequired && !config.checkoutEnabled) {
      throw new CommerceError("unavailable");
    }
    const delivery = deliveryMethodSchema.parse(
      (
        await c.query(
          `SELECT ${deliveryColumns} FROM zuma.delivery_methods WHERE id=$1 AND is_active${locking ? " FOR SHARE" : ""}`,
          [input.deliveryId],
        )
      ).rows[0],
    );
    const payment = paymentMethodSchema.parse(
      (
        await c.query(
          `SELECT ${paymentColumns} FROM zuma.payment_methods WHERE id=$1 AND is_active${locking ? " FOR SHARE" : ""}`,
          [input.paymentId],
        )
      ).rows[0],
    );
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
        `SELECT v.id,p.name,v.label,v.sku,v.regular_price_cents::text AS price,v.availability_mode AS mode,coalesce(i.physical-i.reserved,0) AS available FROM zuma.product_variants v JOIN zuma.products p ON p.id=v.product_id JOIN zuma.categories cat ON cat.id=p.category_id LEFT JOIN zuma.brands b ON b.id=p.brand_id LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id WHERE v.id=ANY($1::uuid[]) AND v.is_active AND p.status='published' AND p.primary_image_url IS NOT NULL AND cat.is_active AND (b.id IS NULL OR b.is_active) ORDER BY v.id ${locking ? "FOR SHARE OF v,p,cat" : ""}`,
        [input.lines.map((l) => l.variantId)],
      )
    ).rows;
    if (rows.length !== input.lines.length) {
      throw new CommerceError("unavailable");
    }
    const lines: QuotedLine[] = input.lines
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
        number = "Z-" + id.replaceAll("-", "").slice(0, 16).toUpperCase();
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
          JSON.stringify(quote.delivery),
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
          "INSERT INTO zuma.shop_order_lines(id,order_id,variant_id,product_name,variant_label,sku,availability_mode,quantity,unit_cents,total_cents) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)",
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
          ],
        );
      }
      await c.query(
        "INSERT INTO zuma.order_events(id,order_id,operation_id,kind) VALUES($1,$2,$3,'created')",
        [randomUUID(), id, input.operationId],
      );
      await c.query(
        "INSERT INTO zuma.notification_outbox(id,order_id,state,last_error) VALUES($1,$2,'failed','provider_missing')",
        [randomUUID(), id],
      );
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
    const lines = (
      await c.query(
        `SELECT variant_id AS "variantId",product_name AS "productName",variant_label AS label,quantity,unit_cents::text AS "unitCents",total_cents::text AS "totalCents" FROM zuma.shop_order_lines WHERE order_id=$1 ORDER BY id`,
        [id],
      )
    ).rows;
    const config = await this.configurationOn(c);
    return {
      ...order,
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
            `SELECT o.id,o.number,o.customer_name AS name,o.status,o.total_cents::text AS "totalCents",o.created_at AS "createdAt",o.reviewed_at AS "reviewedAt",coalesce((SELECT sum(amount_cents)::text FROM zuma.manual_payments p WHERE p.order_id=o.id),'0') AS "paidCents" FROM zuma.shop_orders o WHERE $1='' OR strpos(lower(o.number),lower($1))>0 OR strpos(lower(o.customer_name),lower($1))>0 ORDER BY o.created_at DESC LIMIT 100 OFFSET $2`,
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
          }>(
            `SELECT id,customer_name AS name,phone,email,city,count,created_at AS "createdAt" FROM (SELECT id,customer_name,phone,email,city,created_at,count(*) OVER(PARTITION BY phone)::int AS count,row_number() OVER(PARTITION BY phone ORDER BY created_at DESC,id) AS position FROM zuma.shop_orders) latest WHERE position=1 ORDER BY created_at DESC,id LIMIT 100 OFFSET $1`,
            [(page - 1) * 100],
          )
        ).rows,
    );
  }
  async operationStatus(access: AdministrationAccess, value: unknown) {
    const v = z
      .strictObject({
        action: z.enum(["inventory", "order", "payment-confirmation"]),
        operationId: z.uuid(),
        targetId: z.uuid(),
      })
      .parse(value);
    return this.admin(access, async (c, actor) => {
      await lock(c, v.operationId);
      const query =
        v.action === "inventory"
          ? "SELECT variant_id AS target,administrator_id AS actor FROM zuma.inventory_movements WHERE operation_id=$1"
          : v.action === "order"
            ? "SELECT order_id AS target,administrator_id AS actor FROM zuma.order_events WHERE operation_id=$1"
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
    const lines = (
      await c.query<QuotedLine>(
        `SELECT variant_id AS "variantId",product_name AS "productName",variant_label AS label,sku,availability_mode AS "availabilityMode",quantity,unit_cents::text AS "unitCents",total_cents::text AS "totalCents" FROM zuma.shop_order_lines WHERE order_id=$1 ORDER BY variant_id`,
        [id],
      )
    ).rows;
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
    return {
      ...row,
      lines,
      events,
      payments,
      paidCents: payments.reduce((n, p) => n + BigInt(p.amountCents), BigInt(0)).toString(),
    };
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
        );
        if (
          quote.totalCents !== order.totalCents ||
          quote.lines.some((l) => {
            const old = order.lines.find((r) => r.variantId === l.variantId);
            return (
              !old || old.unitCents !== l.unitCents || old.availabilityMode !== l.availabilityMode
            );
          })
        ) {
          throw new CommerceError("changed");
        }
      }
      if (
        (input.action === "cancel" && !["pending", "confirmed"].includes(order.status)) ||
        (input.action === "dispatch" && order.status !== "confirmed")
      ) {
        throw new CommerceError("state");
      }
      if (
        input.action === "confirm" ||
        input.action === "dispatch" ||
        (input.action === "cancel" && order.status === "confirmed")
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
    const input = paymentConfirmationSchema.parse(value);
    return this.admin(access, async (c, actor) => {
      await lock(c, input.operationId);
      await c.query("SELECT id FROM zuma.shop_orders WHERE id=$1 FOR UPDATE", [input.orderId]);
      const order = await this.orderOn(c, input.orderId);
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
        order.status === "cancelled" ||
        BigInt(order.paidCents) + BigInt(input.amountCents) > BigInt(order.totalCents)
      ) {
        throw new CommerceError("state");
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
  async saveSettings(
    access: AdministrationAccess,
    kind: "configuration" | "delivery" | "payment" | "policy",
    value: unknown,
  ) {
    return this.admin(access, async (c, actor) => {
      if (kind === "configuration") {
        const v = shopConfigurationSchema.parse(value);
        if (v.checkoutEnabled) {
          const methods = await c.query(
            "SELECT EXISTS(SELECT 1 FROM zuma.delivery_methods WHERE is_active) AND EXISTS(SELECT 1 FROM zuma.payment_methods WHERE is_active) AS ready",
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
        await c.query(
          "INSERT INTO zuma.payment_methods(id,name,kind,instructions,qr_url,is_active) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO UPDATE SET name=$2,kind=$3,instructions=$4,qr_url=$5,is_active=$6,updated_at=now()",
          [v.id, v.name, v.kind, v.instructions, v.qrUrl, v.isActive],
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
