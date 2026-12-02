import "server-only";
import type { PoolClient } from "pg";
import { RepositoryError } from "./database.ts";
import { verifiedPhotoEvidence, verifiedPhotoSelection } from "./verified-catalog-photos.ts";
import {
  commercialProof,
  definitiveUpdateMatches,
  type CommercialProof,
} from "../services/catalog/commercial-update.ts";
import type { UpdateSnapshot } from "../services/catalog/update-sheet.ts";
import type { ReviewRecord } from "../services/catalog/commercial-review.ts";

export const CATALOG_UPDATE_MARKER = "zuma:catalog-updates:v1:emdbwbiybqbotwdtlula";
export class CatalogUpdateApplicationError extends RepositoryError {
  readonly reason: string;
  constructor(
    reason: string,
    message = "La actualización no se confirmó. Consulta el lote antes de reintentar",
  ) {
    super("constraint_violation");
    this.reason = reason;
    this.message = message;
  }
}
export async function catalogUpdateInstalled(c: PoolClient) {
  const row = (
    await c.query(
      "SELECT obj_description(to_regclass('zuma.catalog_update_batches'),'pg_class') AS batches,obj_description(to_regclass('zuma.catalog_variant_updates'),'pg_class') AS updates",
    )
  ).rows[0];
  if (!row || (!row.batches && !row.updates)) {
    return false;
  }
  if (row.batches !== CATALOG_UPDATE_MARKER || row.updates !== CATALOG_UPDATE_MARKER) {
    throw new CatalogUpdateApplicationError("extension_invalid");
  }
  return true;
}
export async function readCommercialStates(
  c: PoolClient,
  records: UpdateSnapshot[],
  raw: ReviewRecord[],
  installed: boolean,
) {
  const products = [...new Set(records.map((r) => r.productId))];
  const photos = raw.length
    ? (
        await c.query(
          verifiedPhotoSelection.replaceAll("$9", "$1") + " AND ph.product_id=ANY($2::uuid[])",
          [verifiedPhotoEvidence, products],
        )
      ).rows
    : [];
  const events =
    installed && records.length
      ? (
          await c.query(
            "SELECT DISTINCT ON (variant_id) variant_id,intent,after_data,proof,version FROM zuma.catalog_variant_updates WHERE variant_id=ANY($1::uuid[]) ORDER BY variant_id,version DESC",
            [records.map((r) => r.variantId)],
          )
        ).rows
      : [];
  const proofs = new Map<string, CommercialProof | null>();
  const snapshots = records.map((record) => {
    const proof = commercialProof(
      record,
      raw.find((r) => r.product_id === record.productId),
      photos.some((p) => p.product_id === record.productId && p.clear === true),
    );
    proofs.set(record.variantId, proof);
    const event = events.find((e) => e.variant_id === record.variantId);
    return event && definitiveUpdateMatches(record, proof, event)
      ? { ...record, dataState: "COMERCIAL_DEFINITIVO" as const }
      : record;
  });
  return { snapshots, proofs };
}
