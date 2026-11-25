-- REVISIÓN PENDIENTE. No ejecutado ni validado contra PostgreSQL.
-- Solo para una base nueva aislada y autorizada, sin un esquema zuma existente.
-- Ejecutar posteriormente con un rol de migraciones; nunca con zuma_app.
-- No crea usuarios, no contiene credenciales y no modifica otros esquemas.
BEGIN;

CREATE SCHEMA zuma;
REVOKE ALL ON SCHEMA zuma FROM PUBLIC;

CREATE TABLE zuma.brands (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
    slug text NOT NULL UNIQUE CHECK (char_length(slug) <= 100 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT brand_name_not_blank CHECK (name ~ '[^[:space:]]' AND name !~ '[[:cntrl:]]')
);

CREATE TABLE zuma.categories (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120 AND name = btrim(name)),
    slug text NOT NULL UNIQUE CHECK (char_length(slug) <= 100 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT category_name_not_blank CHECK (name ~ '[^[:space:]]' AND name !~ '[[:cntrl:]]')
);

CREATE TABLE zuma.products (
    id uuid PRIMARY KEY,
    brand_id uuid REFERENCES zuma.brands(id) ON DELETE RESTRICT,
    category_id uuid NOT NULL REFERENCES zuma.categories(id) ON DELETE RESTRICT,
    name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200 AND name = btrim(name)),
    slug text NOT NULL UNIQUE CHECK (char_length(slug) <= 100 AND slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
    description text NOT NULL DEFAULT '' CHECK (char_length(description) <= 4000),
    status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'disabled')),
    is_featured boolean NOT NULL DEFAULT false,
    primary_image_url text,
    primary_image_alt text,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT product_name_not_blank CHECK (name ~ '[^[:space:]]' AND name !~ '[[:cntrl:]]'),
    CONSTRAINT image_reference_pair CHECK ((primary_image_url IS NULL) = (primary_image_alt IS NULL)),
    CONSTRAINT image_url_https CHECK (
        primary_image_url IS NULL OR
        (char_length(primary_image_url) <= 2048 AND primary_image_url ~ '^https://[^[:space:]]+$')
    ),
    CONSTRAINT image_alt_not_blank CHECK (
        primary_image_alt IS NULL OR
        (char_length(primary_image_alt) BETWEEN 1 AND 200 AND primary_image_alt ~ '[^[:space:]]'
         AND primary_image_alt = btrim(primary_image_alt) AND primary_image_alt !~ '[[:cntrl:]]')
    ),
    CONSTRAINT published_image_required CHECK (status <> 'published' OR primary_image_url IS NOT NULL)
);

CREATE TABLE zuma.product_variants (
    id uuid PRIMARY KEY,
    product_id uuid NOT NULL REFERENCES zuma.products(id) ON DELETE RESTRICT,
    sku text NOT NULL UNIQUE CHECK (
        char_length(sku) <= 64 AND sku ~ '^[A-Z0-9]+([-._][A-Z0-9]+)*$'
    ),
    label text NOT NULL CHECK (char_length(label) BETWEEN 1 AND 120 AND label = btrim(label)),
    acquisition_cost_cents bigint NOT NULL CHECK (acquisition_cost_cents BETWEEN 0 AND 999999999999),
    regular_price_cents bigint NOT NULL CHECK (regular_price_cents BETWEEN 1 AND 999999999999),
    availability_mode text NOT NULL CHECK (availability_mode IN ('stock', 'on_request')),
    is_active boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT variant_label_not_blank CHECK (label ~ '[^[:space:]]' AND label !~ '[[:cntrl:]]')
);

CREATE INDEX products_category_status_idx ON zuma.products(category_id, status);
CREATE INDEX products_brand_idx ON zuma.products(brand_id);
CREATE INDEX product_variants_product_idx ON zuma.product_variants(product_id);

REVOKE ALL ON ALL TABLES IN SCHEMA zuma FROM PUBLIC;

-- Los permisos de zuma_app se revisarán en el entorno aislado del bloque 2.
-- PUBLIC no recibe acceso a las tablas. No se conceden permisos DDL al backend.
-- La coherencia de publicación con variantes se valida en el agregado de aplicación;
-- todavía no hay un servicio persistente ni un trigger que la garantice entre tablas.
COMMIT;
