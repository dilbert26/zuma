-- Preparación local: NO aplicada. Extensión aditiva; no cambia precios, stock ni pedidos.
BEGIN;
SELECT pg_advisory_xact_lock(928431,11);
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '10s';
DO $$ BEGIN
 IF obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'projectRef' IS DISTINCT FROM 'emdbwbiybqbotwdtlula'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'contractVersion' IS DISTINCT FROM '7'
 OR to_regclass('zuma.catalog_variant_updates') IS NULL
 THEN RAISE EXCEPTION 'Destino o contrato de desarrollo no autorizado'; END IF;
END $$;
CREATE TABLE zuma.seller_profile (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 profile jsonb NOT NULL CHECK(COALESCE(jsonb_typeof(profile)='object'
   AND profile->>'country'='BO' AND profile->>'currency'='BOB'
   AND octet_length(profile::text)<=16384,false)),
 administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE zuma.order_fulfillment_events (
 id uuid PRIMARY KEY,
 operation_id uuid NOT NULL UNIQUE,
 order_id uuid NOT NULL REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN ('payment_review','preparing','delivered')),
 note text NOT NULL CHECK(length(note) BETWEEN 3 AND 1000),
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 -- Momento de inserción después del bloqueo del pedido, no inicio de la transacción.
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX order_fulfillment_events_order_idx ON zuma.order_fulfillment_events(order_id,created_at DESC,id);
REVOKE ALL ON zuma.seller_profile,zuma.order_fulfillment_events FROM PUBLIC,anon,authenticated,service_role,zuma_app;
GRANT SELECT ON zuma.seller_profile,zuma.order_fulfillment_events TO zuma_app;
GRANT INSERT(singleton,profile,administrator_id) ON zuma.seller_profile TO zuma_app;
GRANT UPDATE(profile,administrator_id,updated_at) ON zuma.seller_profile TO zuma_app;
GRANT INSERT(id,operation_id,order_id,administrator_id,kind,note,request_sha256) ON zuma.order_fulfillment_events TO zuma_app;
COMMENT ON TABLE zuma.seller_profile IS 'zuma-bolivia-launch-v1';
COMMENT ON TABLE zuma.order_fulfillment_events IS 'zuma-fulfillment-v1';
COMMIT;
