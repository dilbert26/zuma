-- Extensión de revisión comercial; no altera el contrato operativo 7 ni 0001–0008.
-- Preparada para revisión. No se aplica automáticamente al arrancar la aplicación.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SELECT pg_advisory_xact_lock(hashtextextended('zuma:catalog-approvals:1',0));
DO $$ BEGIN
 IF current_database() <> 'postgres' OR current_user <> 'postgres'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'purpose' IS DISTINCT FROM 'zuma-development'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'projectRef' IS DISTINCT FROM 'emdbwbiybqbotwdtlula'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'contractVersion' IS DISTINCT FROM '7'
 OR obj_description('zuma.catalog_import_batches'::regclass,'pg_class') IS DISTINCT FROM 'zuma:catalog-sources:v1:emdbwbiybqbotwdtlula'
 THEN RAISE EXCEPTION 'Destino o extensión documental no autorizados'; END IF;
END $$;
CREATE TABLE zuma.catalog_commercial_approvals (
 source_id uuid PRIMARY KEY REFERENCES zuma.catalog_source_items(id) ON DELETE RESTRICT,
 operation_id uuid NOT NULL UNIQUE,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 source_revision text NOT NULL CHECK(source_revision ~ '^[a-f0-9]{64}$'),
 administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 variant_id uuid NOT NULL UNIQUE REFERENCES zuma.product_variants(id) ON DELETE RESTRICT,
 approved_photo_sha256 text CHECK(approved_photo_sha256 IS NULL OR approved_photo_sha256 ~ '^[a-f0-9]{64}$'),
 decision jsonb NOT NULL CHECK(jsonb_typeof(decision)='object' AND octet_length(decision::text)<=8192
   AND decision @> '{"identityConfirmed":true}'::jsonb
   AND (decision->>'sourceId') IS NOT DISTINCT FROM source_id::text
   AND (decision->>'operationId') IS NOT DISTINCT FROM operation_id::text
   AND (decision->>'revision') IS NOT DISTINCT FROM source_revision),
 created_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON TABLE zuma.catalog_commercial_approvals IS 'zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula';
REVOKE ALL ON zuma.catalog_commercial_approvals FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON zuma.catalog_commercial_approvals TO zuma_app;
GRANT INSERT(source_id,operation_id,request_sha256,source_revision,administrator_id,variant_id,approved_photo_sha256,decision) ON zuma.catalog_commercial_approvals TO zuma_app;
-- Registro inmutable: sin UPDATE/DELETE, sin acceso a otros roles ni privilegios DDL.
COMMIT;
