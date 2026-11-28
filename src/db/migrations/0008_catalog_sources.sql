-- Extensión aditiva de importación documental. El contrato operativo 7 no cambia:
-- no se altera ninguna tabla, función ni migración anterior. Su versión se fija
-- en el comentario de catalog_import_batches y su huella se verifica al aplicar.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SELECT pg_advisory_xact_lock(hashtextextended('zuma:catalog-sources:1',0));
DO $$
DECLARE marker jsonb;
BEGIN
    SELECT obj_description('zuma'::regnamespace,'pg_namespace')::jsonb INTO marker;
    IF current_database() <> 'postgres' OR current_user <> 'postgres'
      OR marker->>'purpose' IS DISTINCT FROM 'zuma-development'
      OR marker->>'projectRef' IS DISTINCT FROM 'emdbwbiybqbotwdtlula'
      OR marker->>'contractVersion' IS DISTINCT FROM '7'
    THEN RAISE EXCEPTION 'Destino de importación no autorizado'; END IF;
END;
$$;

CREATE TABLE zuma.catalog_import_batches (
    id uuid PRIMARY KEY,
    manifest_sha256 text NOT NULL UNIQUE CHECK (manifest_sha256 ~ '^[a-f0-9]{64}$'),
    campaign text NOT NULL CHECK (campaign = '2026-18'),
    project_ref text NOT NULL CHECK (project_ref = 'emdbwbiybqbotwdtlula'),
    operator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
    documents jsonb NOT NULL CHECK (jsonb_typeof(documents) = 'array' AND jsonb_array_length(documents) = 3 AND octet_length(documents::text) <= 4096),
    rights_confirmed boolean NOT NULL CHECK (rights_confirmed),
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
COMMENT ON TABLE zuma.catalog_import_batches IS 'zuma:catalog-sources:v1:emdbwbiybqbotwdtlula';

CREATE TABLE zuma.catalog_source_items (
    id uuid PRIMARY KEY,
    batch_id uuid NOT NULL REFERENCES zuma.catalog_import_batches(id) ON DELETE RESTRICT,
    identity_sha256 text NOT NULL UNIQUE CHECK (identity_sha256 ~ '^[a-f0-9]{64}$'),
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
    brand text NOT NULL CHECK (brand IN ('esika','cyzone','lbel')),
    commercial_code text NOT NULL CHECK (commercial_code ~ '^[0-9]{5,10}$'),
    product_id uuid NOT NULL UNIQUE REFERENCES zuma.products(id) ON DELETE RESTRICT,
    variant_id uuid UNIQUE REFERENCES zuma.product_variants(id) ON DELETE RESTRICT,
    sale_unit text NOT NULL CHECK (sale_unit IN ('unit','pair','set','kit')),
    net_quantity numeric(11,3),
    net_unit text CHECK (net_unit IN ('ml','L','g','kg')),
    piece_count integer CHECK (piece_count BETWEEN 1 AND 10000),
    specifications jsonb NOT NULL CHECK (jsonb_typeof(specifications) = 'object' AND octet_length(specifications::text) <= 16384),
    evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'object' AND octet_length(evidence::text) <= 65536),
    state text NOT NULL CHECK (state IN ('prepared','imported')),
    photo_id uuid UNIQUE REFERENCES zuma.product_photos(id) ON DELETE RESTRICT,
    lease_id uuid,
    lease_until timestamptz,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT source_content_pair CHECK ((net_quantity IS NULL) = (net_unit IS NULL)),
    CONSTRAINT source_content_positive CHECK (net_quantity IS NULL OR net_quantity > 0),
    CONSTRAINT source_lease_pair CHECK ((lease_id IS NULL) = (lease_until IS NULL)),
    CONSTRAINT source_imported_no_lease CHECK (state <> 'imported' OR lease_id IS NULL),
    CONSTRAINT source_set_not_aggregate CHECK (sale_unit NOT IN ('set','kit') OR net_quantity IS NULL)
);
CREATE INDEX catalog_source_items_batch_idx ON zuma.catalog_source_items(batch_id);
CREATE INDEX catalog_source_items_code_idx ON zuma.catalog_source_items(brand,commercial_code);
CREATE INDEX catalog_source_items_recovery_idx ON zuma.catalog_source_items(lease_until) WHERE state = 'prepared';

REVOKE ALL ON zuma.catalog_import_batches,zuma.catalog_source_items FROM PUBLIC;
GRANT SELECT ON zuma.catalog_import_batches,zuma.catalog_source_items TO zuma_app;
GRANT INSERT (id,manifest_sha256,campaign,project_ref,operator_id,documents,rights_confirmed) ON zuma.catalog_import_batches TO zuma_app;
GRANT INSERT (id,batch_id,identity_sha256,request_sha256,brand,commercial_code,product_id,sale_unit,net_quantity,net_unit,piece_count,specifications,evidence,state,photo_id,lease_id,lease_until) ON zuma.catalog_source_items TO zuma_app;
GRANT UPDATE (state,lease_id,lease_until,updated_at) ON zuma.catalog_source_items TO zuma_app;
-- Sin DELETE, sin UPDATE de evidencia/identidad/precios y sin GRANT general.
-- La activación futura de variantes y precios comerciales requiere revisión.
COMMIT;
