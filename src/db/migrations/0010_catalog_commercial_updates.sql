-- Extensión aditiva de 0009; no cambia el contrato operativo 7 ni datos existentes.
-- Aplicación remota pendiente de autorización expresa; nunca se ejecuta al arrancar.
BEGIN;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '15s';
SELECT pg_advisory_xact_lock(hashtextextended('zuma:catalog-updates:1',0));
DO $$ BEGIN
 IF current_database()<>'postgres' OR current_user<>'postgres'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'purpose' IS DISTINCT FROM 'zuma-development'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'projectRef' IS DISTINCT FROM 'emdbwbiybqbotwdtlula'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'contractVersion' IS DISTINCT FROM '7'
 OR obj_description('zuma.catalog_commercial_approvals'::regclass,'pg_class') IS DISTINCT FROM 'zuma:catalog-approvals:v1:emdbwbiybqbotwdtlula'
 THEN RAISE EXCEPTION 'Destino o aprobación inicial no autorizados'; END IF;
END $$;

CREATE TABLE zuma.catalog_update_batches (
 id uuid PRIMARY KEY,
 administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 plan_sha256 text NOT NULL CHECK(plan_sha256 ~ '^[a-f0-9]{64}$'),
 payload jsonb NOT NULL CHECK(COALESCE(jsonb_typeof(payload)='object' AND octet_length(payload::text)<=2000000
   AND jsonb_typeof(payload->'rows')='array' AND jsonb_array_length(payload->'rows') BETWEEN 1 AND 250
   AND payload @> '{"valuesConfirmed":true}'::jsonb,false)),
 confirmed_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE zuma.catalog_variant_updates (
 operation_id uuid PRIMARY KEY,
 batch_id uuid NOT NULL REFERENCES zuma.catalog_update_batches(id) ON DELETE RESTRICT,
 variant_id uuid NOT NULL REFERENCES zuma.product_variants(id) ON DELETE RESTRICT,
 version integer NOT NULL CHECK(version>0),
 sku text NOT NULL CHECK(length(sku) BETWEEN 1 AND 64),
 intent text NOT NULL CHECK(intent IN ('PRUEBA','COMERCIAL')),
 reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 1000),
 before_data jsonb NOT NULL CHECK(jsonb_typeof(before_data)='object' AND octet_length(before_data::text)<=8192),
 after_data jsonb NOT NULL CHECK(jsonb_typeof(after_data)='object' AND octet_length(after_data::text)<=8192),
 proof jsonb CHECK(proof IS NULL OR (jsonb_typeof(proof)='object' AND octet_length(proof::text)<=2048)),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(batch_id,variant_id), UNIQUE(variant_id,version),
 CHECK(COALESCE(intent<>'COMERCIAL' OR (proof IS NOT NULL AND after_data->>'dataState'='COMERCIAL_DEFINITIVO'),false)),
 CHECK(COALESCE(intent<>'PRUEBA' OR after_data->>'dataState'<>'COMERCIAL_DEFINITIVO',false)),
 CHECK(COALESCE((before_data->>'sku')=sku AND (after_data->>'sku')=sku,false)),
 CHECK(COALESCE(before_data->>'variantId'=variant_id::text AND after_data->>'variantId'=variant_id::text
   AND before_data->'productId'=after_data->'productId',false)),
 CHECK(COALESCE(jsonb_typeof(after_data->'price')='string' AND jsonb_typeof(after_data->'cost')='string'
   AND (after_data->>'price') ~ '^[1-9][0-9]{0,11}$'
   AND (after_data->>'price')::numeric<=999999999999
   AND (after_data->>'cost') ~ '^(0|[1-9][0-9]{0,11})$'
   AND (after_data->>'cost')::numeric<=999999999999,false)),
 CHECK(COALESCE(after_data->'reserved'=before_data->'reserved'
   AND after_data->'mode'=before_data->'mode'
   AND after_data->>'mode' IN ('stock','on_request')
   AND after_data->>'dataState' IN ('COMERCIAL_DEFINITIVO','PROVISIONAL_DE_PRUEBA','APROBACION_COMERCIAL_REGISTRADA','PENDIENTE_CONFIRMACION_COMERCIAL')
   AND (after_data->>'mode'<>'stock' OR (
     jsonb_typeof(after_data->'physical')='number' AND jsonb_typeof(after_data->'reserved')='number'
     AND (after_data->>'physical') ~ '^(0|[1-9][0-9]{0,6})$'
     AND (after_data->>'reserved') ~ '^(0|[1-9][0-9]{0,6})$'
     AND (after_data->>'physical')::integer BETWEEN (after_data->>'reserved')::integer AND 1000000)),false))
);
CREATE INDEX catalog_update_batches_actor_created_idx ON zuma.catalog_update_batches(administrator_id,confirmed_at DESC);
CREATE INDEX catalog_variant_updates_batch_idx ON zuma.catalog_variant_updates(batch_id);
COMMENT ON TABLE zuma.catalog_update_batches IS 'zuma:catalog-updates:v1:emdbwbiybqbotwdtlula';
COMMENT ON TABLE zuma.catalog_variant_updates IS 'zuma:catalog-updates:v1:emdbwbiybqbotwdtlula';
REVOKE ALL ON zuma.catalog_update_batches,zuma.catalog_variant_updates FROM PUBLIC,anon,authenticated,service_role,zuma_app;
GRANT SELECT ON zuma.catalog_update_batches,zuma.catalog_variant_updates TO zuma_app;
GRANT INSERT(id,administrator_id,request_sha256,plan_sha256,payload) ON zuma.catalog_update_batches TO zuma_app;
GRANT INSERT(operation_id,batch_id,variant_id,version,sku,intent,reason,before_data,after_data,proof) ON zuma.catalog_variant_updates TO zuma_app;
-- Sin UPDATE/DELETE de evidencia, privilegios DDL, nuevas secuencias ni permisos generales.
-- Los valores anteriores son un respaldo privado; cualquier reversión se registra como otro lote.
COMMIT;
