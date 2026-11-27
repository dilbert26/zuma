-- Evolución aditiva del contrato 4. Solo zuma-development; sin datos de prueba.
-- El ejecutor verifica huellas y fija el marcador 5 antes del COMMIT.
BEGIN;
SELECT pg_advisory_xact_lock(928431,5);
DO $$ BEGIN
 IF obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'projectRef' IS DISTINCT FROM 'emdbwbiybqbotwdtlula'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'contractVersion' IS DISTINCT FROM '4'
 THEN RAISE EXCEPTION 'Contrato de desarrollo no autorizado'; END IF;
END $$;

CREATE TABLE zuma.shop_configuration (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 name text NOT NULL DEFAULT 'Zuma' CHECK(char_length(name) BETWEEN 1 AND 120),
 whatsapp text NOT NULL DEFAULT '' CHECK(whatsapp='' OR whatsapp ~ '^[1-9][0-9]{7,14}$'),
 contact_email text NOT NULL DEFAULT '' CHECK(char_length(contact_email)<=254),
 city text NOT NULL DEFAULT 'Santa Cruz de la Sierra' CHECK(char_length(city)<=120),
 checkout_enabled boolean NOT NULL DEFAULT false,
 announcement text NOT NULL DEFAULT '' CHECK(char_length(announcement)<=300),
 hero_title text NOT NULL DEFAULT 'Tu esencia, a tu manera.' CHECK(char_length(hero_title) BETWEEN 1 AND 160),
 hero_text text NOT NULL DEFAULT '' CHECK(char_length(hero_text)<=600),
 updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE zuma.delivery_methods (
 id uuid PRIMARY KEY,
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),
 kind text NOT NULL CHECK(kind IN ('delivery','pickup')),
 instructions text NOT NULL CHECK(char_length(instructions) BETWEEN 1 AND 2000),
 fee_cents bigint NOT NULL DEFAULT 0 CHECK(fee_cents BETWEEN 0 AND 999999999999),
 is_active boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE zuma.payment_methods (
 id uuid PRIMARY KEY,
 name text NOT NULL CHECK(char_length(name) BETWEEN 1 AND 120),
 kind text NOT NULL CHECK(kind IN ('transfer','qr','cash')),
 instructions text NOT NULL CHECK(char_length(instructions) BETWEEN 1 AND 4000),
 qr_url text CHECK(qr_url IS NULL OR (length(qr_url)<=2048 AND qr_url ~ '^https://[^[:space:]]+$')),
 is_active boolean NOT NULL DEFAULT false,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE zuma.policy_documents (
 id uuid PRIMARY KEY,
 slug text NOT NULL UNIQUE CHECK(slug IN ('privacidad','condiciones','entregas','cancelaciones','devoluciones')),
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
 draft text NOT NULL DEFAULT '' CHECK(length(draft)<=30000),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE zuma.policy_versions (
 id uuid PRIMARY KEY,
 document_id uuid NOT NULL REFERENCES zuma.policy_documents(id) ON DELETE RESTRICT,
 version integer NOT NULL CHECK(version>0),
 title text NOT NULL,
 content text NOT NULL CHECK(length(content) BETWEEN 1 AND 30000),
 published_at timestamptz NOT NULL DEFAULT now(),
 administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 UNIQUE(document_id,version)
);

CREATE TABLE zuma.inventory_balances (
 variant_id uuid PRIMARY KEY REFERENCES zuma.product_variants(id) ON DELETE RESTRICT,
 physical integer NOT NULL DEFAULT 0 CHECK(physical BETWEEN 0 AND 1000000),
 reserved integer NOT NULL DEFAULT 0 CHECK(reserved>=0 AND reserved<=physical),
 minimum integer NOT NULL DEFAULT 0 CHECK(minimum BETWEEN 0 AND 1000000),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE zuma.shop_orders (
 id uuid PRIMARY KEY,
 number text NOT NULL UNIQUE,
 operation_id uuid NOT NULL UNIQUE,
 request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 receipt_sha256 text NOT NULL CHECK(receipt_sha256 ~ '^[a-f0-9]{64}$'),
 customer_name text NOT NULL CHECK(length(customer_name) BETWEEN 1 AND 160),
 phone text NOT NULL CHECK(phone ~ '^\+?[1-9][0-9]{7,14}$'),
 email text NOT NULL DEFAULT '' CHECK(length(email)<=254),
 address text NOT NULL DEFAULT '' CHECK(length(address)<=1000),
 city text NOT NULL DEFAULT '' CHECK(length(city)<=120),
 notes text NOT NULL DEFAULT '' CHECK(length(notes)<=2000),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','dispatched','cancelled')),
 reviewed_at timestamptz,
 delivery_method_id uuid NOT NULL REFERENCES zuma.delivery_methods(id) ON DELETE RESTRICT,
 payment_method_id uuid NOT NULL REFERENCES zuma.payment_methods(id) ON DELETE RESTRICT,
 delivery_snapshot jsonb NOT NULL CHECK(jsonb_typeof(delivery_snapshot)='object'),
 payment_snapshot jsonb NOT NULL CHECK(jsonb_typeof(payment_snapshot)='object'),
 subtotal_cents bigint NOT NULL CHECK(subtotal_cents BETWEEN 1 AND 999999999999),
 delivery_cents bigint NOT NULL CHECK(delivery_cents BETWEEN 0 AND 999999999999),
 total_cents bigint NOT NULL CHECK(total_cents=subtotal_cents+delivery_cents AND total_cents<=999999999999),
 currency text NOT NULL DEFAULT 'BOB' CHECK(currency='BOB'),
 policy_versions jsonb NOT NULL CHECK(jsonb_typeof(policy_versions)='array'),
 promotional_consent boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX shop_orders_status_created_idx ON zuma.shop_orders(status,created_at DESC);
CREATE TABLE zuma.shop_order_lines (
 id uuid PRIMARY KEY,
 order_id uuid NOT NULL REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 variant_id uuid NOT NULL REFERENCES zuma.product_variants(id) ON DELETE RESTRICT,
 product_name text NOT NULL,
 variant_label text NOT NULL,
 sku text NOT NULL,
 availability_mode text NOT NULL CHECK(availability_mode IN ('stock','on_request')),
 quantity integer NOT NULL CHECK(quantity BETWEEN 1 AND 99),
 unit_cents bigint NOT NULL CHECK(unit_cents BETWEEN 1 AND 999999999999),
 total_cents bigint NOT NULL CHECK(total_cents=quantity*unit_cents AND total_cents<=999999999999),
 UNIQUE(order_id,variant_id)
);
CREATE INDEX shop_order_lines_variant_idx ON zuma.shop_order_lines(variant_id);
CREATE TABLE zuma.inventory_movements (
 id uuid PRIMARY KEY,
 operation_id uuid NOT NULL,
    request_sha256 text NOT NULL CHECK(request_sha256 ~ '^[a-f0-9]{64}$'),
 variant_id uuid NOT NULL REFERENCES zuma.product_variants(id) ON DELETE RESTRICT,
 order_id uuid REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN ('entry','exit','adjustment','reserve','release','dispatch')),
 previous_physical integer NOT NULL,
 physical integer NOT NULL CHECK(physical BETWEEN 0 AND 1000000),
 previous_reserved integer NOT NULL,
 reserved integer NOT NULL CHECK(reserved>=0 AND reserved<=physical),
 reason text NOT NULL CHECK(length(reason) BETWEEN 3 AND 2000),
 administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(operation_id,variant_id)
);
CREATE INDEX inventory_movements_variant_created_idx ON zuma.inventory_movements(variant_id,created_at DESC);
CREATE TABLE zuma.order_events (
 id uuid PRIMARY KEY,
 order_id uuid REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 operation_id uuid NOT NULL UNIQUE,
    request_sha256 text CHECK(request_sha256 IS NULL OR request_sha256 ~ '^[a-f0-9]{64}$'),
 kind text NOT NULL CHECK(kind IN ('created','reviewed','confirmed','cancelled','dispatched','payment','note','configuration','policy')),
 note text NOT NULL DEFAULT '' CHECK(length(note)<=2000),
 administrator_id text REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_created_idx ON zuma.order_events(order_id,created_at);
CREATE TABLE zuma.manual_payments (
 id uuid PRIMARY KEY,
 operation_id uuid NOT NULL UNIQUE,
 order_id uuid NOT NULL REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 method_id uuid NOT NULL REFERENCES zuma.payment_methods(id) ON DELETE RESTRICT,
 amount_cents bigint NOT NULL CHECK(amount_cents BETWEEN 1 AND 999999999999),
 reference text NOT NULL CHECK(length(reference) BETWEEN 1 AND 500),
 administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX manual_payments_order_idx ON zuma.manual_payments(order_id);
CREATE TABLE zuma.notification_outbox (
 id uuid PRIMARY KEY,
 order_id uuid NOT NULL UNIQUE REFERENCES zuma.shop_orders(id) ON DELETE RESTRICT,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sent','failed')),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 20),
 last_error text CHECK(last_error IS NULL OR last_error IN ('provider_missing','delivery_failed')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE zuma.checkout_rate_limits (
 subject_sha256 text NOT NULL CHECK(subject_sha256 ~ '^[a-f0-9]{64}$'),
 action text NOT NULL CHECK(action IN ('quote','checkout','receipt')),
 window_start timestamptz NOT NULL,
 hits integer NOT NULL CHECK(hits>0),
 PRIMARY KEY(subject_sha256,action,window_start)
);

REVOKE ALL ON zuma.shop_configuration,zuma.delivery_methods,zuma.payment_methods,zuma.policy_documents,
 zuma.policy_versions,zuma.inventory_balances,zuma.shop_orders,zuma.shop_order_lines,
 zuma.inventory_movements,zuma.order_events,zuma.manual_payments,zuma.notification_outbox,
 zuma.checkout_rate_limits FROM PUBLIC,zuma_app;
GRANT SELECT,INSERT ON zuma.shop_configuration,zuma.delivery_methods,zuma.payment_methods,
 zuma.policy_documents,zuma.inventory_balances,zuma.shop_orders,zuma.notification_outbox,
 zuma.checkout_rate_limits TO zuma_app;
GRANT UPDATE(name,whatsapp,contact_email,city,checkout_enabled,announcement,hero_title,hero_text,updated_at) ON zuma.shop_configuration TO zuma_app;
GRANT UPDATE(name,kind,instructions,fee_cents,is_active,updated_at) ON zuma.delivery_methods TO zuma_app;
GRANT UPDATE(name,kind,instructions,qr_url,is_active,updated_at) ON zuma.payment_methods TO zuma_app;
GRANT UPDATE(title,draft,updated_at) ON zuma.policy_documents TO zuma_app;
GRANT UPDATE(physical,reserved,minimum,updated_at) ON zuma.inventory_balances TO zuma_app;
GRANT UPDATE(status,reviewed_at,updated_at) ON zuma.shop_orders TO zuma_app;
GRANT UPDATE(state,attempts,last_error,updated_at) ON zuma.notification_outbox TO zuma_app;
GRANT UPDATE(hits) ON zuma.checkout_rate_limits TO zuma_app;
GRANT SELECT,INSERT ON zuma.policy_versions,zuma.shop_order_lines,zuma.inventory_movements,
 zuma.order_events,zuma.manual_payments TO zuma_app;
COMMIT;
