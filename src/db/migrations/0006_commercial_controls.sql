-- Evolución aditiva: campañas, revisión de solicitudes y trazabilidad de privacidad.
BEGIN;
SELECT pg_advisory_xact_lock(928431,6);
DO $$ BEGIN
 IF obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'projectRef' IS DISTINCT FROM 'emdbwbiybqbotwdtlula'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'contractVersion' IS DISTINCT FROM '5'
 THEN RAISE EXCEPTION 'Contrato de desarrollo no autorizado'; END IF;
END $$;

CREATE TABLE zuma.promotions (
 id uuid PRIMARY KEY, version integer NOT NULL DEFAULT 1 CHECK(version>0),
 name text NOT NULL CHECK(length(name) BETWEEN 1 AND 160),
 kind text NOT NULL CHECK(kind IN ('percentage','special')),
 value bigint NOT NULL CHECK(value BETWEEN 1 AND 999999999999 AND (kind<>'percentage' OR value<=99)),
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL CHECK(ends_at>starts_at),
 per_order_limit integer NOT NULL CHECK(per_order_limit BETWEEN 1 AND 4950),
 unit_limit integer NOT NULL CHECK(unit_limit BETWEEN 1 AND 1000000),
 units_consumed integer NOT NULL DEFAULT 0 CHECK(units_consumed BETWEEN 0 AND unit_limit),
 is_active boolean NOT NULL DEFAULT false, updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE zuma.promotion_targets (
 id uuid PRIMARY KEY, promotion_id uuid NOT NULL REFERENCES zuma.promotions(id) ON DELETE RESTRICT,
 product_id uuid REFERENCES zuma.products(id) ON DELETE RESTRICT,
 variant_id uuid REFERENCES zuma.product_variants(id) ON DELETE RESTRICT,
 is_active boolean NOT NULL DEFAULT true,
 CHECK((product_id IS NULL)<>(variant_id IS NULL)),
 UNIQUE NULLS NOT DISTINCT(promotion_id,product_id,variant_id)
);
CREATE INDEX promotion_targets_product_idx ON zuma.promotion_targets(product_id) WHERE is_active;
CREATE INDEX promotion_targets_variant_idx ON zuma.promotion_targets(variant_id) WHERE is_active;
CREATE TABLE zuma.promotion_allocations (
 order_id uuid NOT NULL REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 promotion_id uuid NOT NULL REFERENCES zuma.promotions(id) ON DELETE RESTRICT,
 units integer NOT NULL CHECK(units BETWEEN 1 AND 4950),
 released_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(order_id,promotion_id)
);
ALTER TABLE zuma.shop_order_lines ADD COLUMN promotion_snapshot jsonb
 CHECK(promotion_snapshot IS NULL OR jsonb_typeof(promotion_snapshot)='object');
ALTER TABLE zuma.shop_order_lines ADD COLUMN discount_cents bigint NOT NULL DEFAULT 0;
ALTER TABLE zuma.shop_order_lines DROP CONSTRAINT shop_order_lines_check,
 ADD CONSTRAINT shop_order_lines_pricing_check CHECK(
 discount_cents>=0 AND discount_cents<quantity*unit_cents AND
 total_cents=quantity*unit_cents-discount_cents AND total_cents<=999999999999 AND
 ((promotion_snapshot IS NULL AND discount_cents=0) OR (promotion_snapshot IS NOT NULL AND discount_cents>0)));

CREATE TABLE zuma.order_revisions (
 id uuid PRIMARY KEY, order_id uuid NOT NULL REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 operation_id uuid NOT NULL UNIQUE, request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 lines jsonb NOT NULL CHECK(jsonb_typeof(lines)='array' AND jsonb_array_length(lines) BETWEEN 1 AND 50),
 delivery_method_id uuid NOT NULL REFERENCES zuma.delivery_methods(id) ON DELETE RESTRICT,
 payment_method_id uuid NOT NULL REFERENCES zuma.payment_methods(id) ON DELETE RESTRICT,
 delivery_snapshot jsonb NOT NULL CHECK(jsonb_typeof(delivery_snapshot)='object'),
 payment_snapshot jsonb NOT NULL CHECK(jsonb_typeof(payment_snapshot)='object'),
 subtotal_cents bigint NOT NULL CHECK(subtotal_cents BETWEEN 1 AND 999999999999),
 delivery_cents bigint NOT NULL CHECK(delivery_cents BETWEEN 0 AND 999999999999),
 total_cents bigint NOT NULL CHECK(total_cents=subtotal_cents+delivery_cents AND total_cents<=999999999999),
 reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 2000),
 administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 accepted_at timestamptz, accepted_by text CHECK(accepted_by IN ('customer','administrator')),
 agreement text NOT NULL DEFAULT '' CHECK(length(agreement)<=2000),
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((accepted_at IS NULL AND accepted_by IS NULL AND agreement='') OR (accepted_at IS NOT NULL AND accepted_by IS NOT NULL AND length(agreement)>=3)),
 UNIQUE(order_id,id)
);
CREATE INDEX order_revisions_order_created_idx ON zuma.order_revisions(order_id,created_at);
ALTER TABLE zuma.shop_orders ADD COLUMN current_revision_id uuid,
 ADD CONSTRAINT shop_orders_current_revision_fk FOREIGN KEY(id,current_revision_id)
 REFERENCES zuma.order_revisions(order_id,id) ON DELETE RESTRICT;

CREATE TABLE zuma.consent_events (
 id uuid PRIMARY KEY, operation_id uuid NOT NULL UNIQUE,
 order_id uuid NOT NULL REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 granted boolean NOT NULL, source text NOT NULL CHECK(source IN ('checkout','receipt','administrator')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consent_events_order_created_idx ON zuma.consent_events(order_id,created_at,id);
CREATE TABLE zuma.privacy_requests (
 id uuid PRIMARY KEY, operation_id uuid NOT NULL UNIQUE,
 order_id uuid NOT NULL REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN ('access','correction','deletion','withdrawal')),
 request text NOT NULL CHECK(length(request) BETWEEN 3 AND 2000),
 resolution text NOT NULL DEFAULT '' CHECK(length(resolution)<=2000),
 resolved_at timestamptz, administrator_id text REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((resolved_at IS NULL AND resolution='' AND administrator_id IS NULL) OR
 (resolved_at IS NOT NULL AND length(resolution)>=3 AND administrator_id IS NOT NULL))
);
CREATE INDEX privacy_requests_pending_idx ON zuma.privacy_requests(created_at) WHERE resolved_at IS NULL;

REVOKE ALL ON zuma.promotions,zuma.promotion_targets,zuma.promotion_allocations,
 zuma.order_revisions,zuma.consent_events,zuma.privacy_requests FROM PUBLIC,zuma_app;
GRANT SELECT,INSERT ON zuma.promotions,zuma.promotion_targets,zuma.promotion_allocations,
 zuma.order_revisions,zuma.consent_events,zuma.privacy_requests TO zuma_app;
GRANT UPDATE(version,name,kind,value,starts_at,ends_at,per_order_limit,unit_limit,units_consumed,is_active,updated_at) ON zuma.promotions TO zuma_app;
GRANT UPDATE(is_active) ON zuma.promotion_targets TO zuma_app;
GRANT UPDATE(released_at) ON zuma.promotion_allocations TO zuma_app;
GRANT UPDATE(accepted_at,accepted_by,agreement) ON zuma.order_revisions TO zuma_app;
GRANT UPDATE(current_revision_id) ON zuma.shop_orders TO zuma_app;
GRANT UPDATE(resolution,resolved_at,administrator_id) ON zuma.privacy_requests TO zuma_app;
COMMIT;
