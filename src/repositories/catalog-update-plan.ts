import "server-only";
import { z } from "zod";
import { withClient, type CatalogPool } from "./database.ts";
import { requireAdministrator, requireFreshAdministrator } from "../services/auth/authorization.ts";
import type { AdministrationAccess } from "../types/administration.ts";
import type { AdministratorPrincipal } from "../types/administration.ts";
import type { PoolClient } from "pg";
import { readCatalogReviewRecords } from "./catalog-approval.ts";
import { catalogUpdateInstalled, readCommercialStates } from "./catalog-update-state.ts";
import { commercialBlocker } from "../services/catalog/commercial-update.ts";
import { provisionalCatalogEnabled } from "../config/provisional-catalog.ts";
import { digest } from "../services/catalog/import-manifest.ts";
import {
  CatalogUpdatePlanError,
  updateSnapshotSchema,
  updateSheet,
  parseUpdateSheet,
  reviewUpdateRows,
  type UpdatePlanPreview,
} from "../services/catalog/update-sheet.ts";

export const catalogUpdateProjection = `SELECT v.id AS "variantId",v.product_id AS "productId",v.sku,p.name,v.label,
 v.regular_price_cents::text AS price,v.acquisition_cost_cents::text AS cost,
 i.physical,i.reserved,v.availability_mode AS mode,v.is_active AS active,p.status,
 CASE WHEN v.sku LIKE 'ZUMA-TEST-%' OR EXISTS(SELECT 1 FROM zuma.catalog_commercial_approvals a WHERE a.variant_id=v.id AND a.decision ? 'provisional') THEN 'PROVISIONAL_DE_PRUEBA'
 WHEN EXISTS(SELECT 1 FROM zuma.catalog_commercial_approvals a WHERE a.variant_id=v.id) THEN 'APROBACION_COMERCIAL_REGISTRADA'
 ELSE 'PENDIENTE_CONFIRMACION_COMERCIAL' END AS "dataState"
 FROM zuma.product_variants v JOIN zuma.products p ON p.id=v.product_id
 LEFT JOIN zuma.inventory_balances i ON i.variant_id=v.id LEFT JOIN zuma.brands b ON b.id=p.brand_id JOIN zuma.categories c ON c.id=p.category_id`;
const requestSchema = z.strictObject({ text: z.string().max(2000000) });
export class CatalogUpdatePlanRepository {
  private readonly pool: CatalogPool;
  constructor(pool: CatalogPool) {
    this.pool = pool;
  }
  private assertDevelopment() {
    if (!provisionalCatalogEnabled()) {
      throw new CatalogUpdatePlanError();
    }
  }
  async template(access: AdministrationAccess, value: unknown) {
    this.assertDevelopment();
    await requireAdministrator(access);
    const f = z
      .strictObject({
        brand: z.string().max(100).default(""),
        category: z.string().max(100).default(""),
        q: z.string().max(100).default(""),
        page: z.coerce.number().int().min(1).max(100).default(1),
      })
      .parse(value);
    return withClient(this.pool, async (c) => {
      const result = await c.query(
        catalogUpdateProjection +
          " WHERE ($1='' OR b.slug=$1) AND ($2='' OR c.slug=$2) AND ($3='' OR strpos(lower(v.sku),lower($3))>0 OR strpos(lower(p.name),lower($3))>0) ORDER BY v.sku LIMIT 250 OFFSET $4",
        [f.brand, f.category, f.q, (f.page - 1) * 250],
      );
      const state = await this.states(c, result.rows);
      return updateSheet(state.snapshots);
    });
  }
  async preview(access: AdministrationAccess, value: unknown): Promise<UpdatePlanPreview> {
    this.assertDevelopment();
    const actor = await requireFreshAdministrator(access);
    const input = requestSchema.parse(value);
    return withClient(
      this.pool,
      async (c) => (await this.prepareClient(c, actor, input.text)).preview,
    );
  }
  private async states(c: PoolClient, values: unknown[]) {
    const records = values.map((r) => updateSnapshotSchema.parse(r)),
      installed = await catalogUpdateInstalled(c);
    const raw = records.length
      ? await readCatalogReviewRecords(c, true, undefined, [
          ...new Set(records.map((r) => r.productId)),
        ])
      : [];
    return { ...(await readCommercialStates(c, records, raw, installed)), installed };
  }
  async prepareClient(c: PoolClient, actor: AdministratorPrincipal, text: string) {
    const parsed = parseUpdateSheet(text);
    const result = parsed.rows.length
      ? await c.query(catalogUpdateProjection + " WHERE v.sku=ANY($1::text[]) ORDER BY v.sku", [
          parsed.rows.map((r) => r.sku),
        ])
      : { rows: [] };
    const state = await this.states(c, result.rows),
      records = state.snapshots;
    const rows: UpdatePlanPreview["rows"] = [];
    for (const [index, row] of parsed.rows.entries()) {
      try {
        rows.push(...reviewUpdateRows([row], records));
      } catch (error) {
        if (!(error instanceof CatalogUpdatePlanError)) {
          throw error;
        }
        parsed.errors.push({ row: parsed.sheetRows[index], message: error.message });
      }
    }
    const blockers = parsed.rows.flatMap((row) => {
      const current = records.find((r) => r.variantId === row.variantId && r.sku === row.sku);
      const message = current
        ? commercialBlocker(row, current, state.proofs.get(row.variantId) ?? null)
        : null;
      return message ? [{ sku: row.sku, message }] : [];
    });
    const preview: UpdatePlanPreview = {
      rows,
      errors: parsed.errors,
      skipped: parsed.skipped,
      planSha256: digest({
        purpose: "catalog-update-proposal",
        projectRef: "emdbwbiybqbotwdtlula",
        administrator: actor.administratorId,
        rows,
        errors: parsed.errors,
        proofs: parsed.rows.map((r) => state.proofs.get(r.variantId) ?? null),
      }),
      applicationEnabled: state.installed,
      photoConfirmationRequired: parsed.rows.some(
        (r) => r.intent === "COMERCIAL" && !!state.proofs.get(r.variantId)?.photoId,
      ),
      blockers,
    };
    return { preview, parsed, records, proofs: state.proofs };
  }
  async confirmProposal(access: AdministrationAccess, value: unknown) {
    const input = z
      .strictObject({
        text: z.string().max(2000000),
        expectedSha256: z.string().regex(/^[a-f0-9]{64}$/),
        confirm: z.literal(true),
      })
      .parse(value);
    const preview = await this.preview(access, { text: input.text });
    if (
      preview.errors.length ||
      !preview.rows.length ||
      preview.planSha256 !== input.expectedSha256
    ) {
      throw new CatalogUpdatePlanError();
    }
    return {
      ...preview,
      purpose: "proposal_only" as const,
      applied: false as const,
      confirmedAt: new Date().toISOString(),
    };
  }
}
