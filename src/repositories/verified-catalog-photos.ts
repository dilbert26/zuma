import "server-only";
import evidence from "../../data/catalogs/c18-2026/verified-photo-priority.json" with { type: "json" };
import { PHOTO_BASE, PHOTO_BUCKET } from "../schemas/product-photos.ts";
import { PROVISIONAL_PLACEHOLDER_KEY } from "../config/provisional-catalog.ts";

// Recibos de aprobaciones ya ejecutadas, no decisiones nuevas ni inferencias por URL.
// PostgreSQL debe confirmar también la asociación y ambos lotes en cada consulta.
export const verifiedPhotoEvidence = JSON.stringify(evidence.proofs);
export const verifiedPhotoSelection = `
 SELECT ph.product_id,proof.family,LEAST(ph.width,ph.height)>=200 AS clear
 FROM jsonb_to_recordset($9::jsonb) AS proof(product_id uuid,photo_id uuid,sha256 text,batch_sha256 text,family text)
 JOIN zuma.product_photos ph ON ph.id=proof.photo_id AND ph.product_id=proof.product_id AND ph.sha256=proof.sha256
 JOIN zuma.products owner ON owner.id=ph.product_id
 JOIN zuma.catalog_source_items source ON source.product_id=ph.product_id AND source.state='imported'
 JOIN zuma.catalog_import_batches origin ON origin.id=source.batch_id
 JOIN zuma.catalog_import_batches approval ON approval.manifest_sha256=proof.batch_sha256
 WHERE ph.state='attached' AND ph.position=0
 AND origin.rights_confirmed AND approval.rights_confirmed
 AND origin.project_ref='emdbwbiybqbotwdtlula' AND approval.project_ref=origin.project_ref
 AND ph.administrator_id=origin.operator_id AND approval.operator_id=origin.operator_id
 AND source.evidence->'review'->>'state'='verified' AND source.evidence->>'confidence'='high'
 AND ph.object_key<>'${PROVISIONAL_PLACEHOLDER_KEY}'
 AND owner.primary_image_url='${PHOTO_BASE}/object/public/${PHOTO_BUCKET}/'||ph.object_key`;
