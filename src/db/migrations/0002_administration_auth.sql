-- ETAPA 3.1: archivo revisable, NO EJECUTADO ni validado en PostgreSQL.
-- Destino exclusivo propuesto: zuma-development / emdbwbiybqbotwdtlula.
-- Requiere 0001 y un rol de migraciones autorizado; nunca ejecutarlo como zuma_app.
-- No contiene INSERT, cuentas, contraseñas, datos de prueba ni acceso a otros esquemas.
-- Campos contrastados con getAuthTables de Better Auth 1.7.28, sin ejecutar su CLI.
BEGIN;

CREATE TABLE zuma.admin_auth_user (
    id text PRIMARY KEY,
    name text NOT NULL,
    email text NOT NULL UNIQUE,
    email_verified boolean NOT NULL DEFAULT false,
    image text,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE zuma.admin_auth_session (
    id text PRIMARY KEY,
    expires_at timestamptz NOT NULL,
    token text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ip_address text,
    user_agent text,
    user_id text NOT NULL REFERENCES zuma.admin_auth_user(id) ON DELETE CASCADE,
    CHECK (expires_at > created_at AND expires_at <= created_at + interval '8 hours')
);
CREATE INDEX admin_auth_session_user_idx ON zuma.admin_auth_session(user_id);
CREATE INDEX admin_auth_session_expiry_idx ON zuma.admin_auth_session(expires_at);

CREATE TABLE zuma.admin_auth_account (
    id text PRIMARY KEY,
    account_id text NOT NULL,
    provider_id text NOT NULL,
    user_id text NOT NULL REFERENCES zuma.admin_auth_user(id) ON DELETE CASCADE,
    access_token text,
    refresh_token text,
    id_token text,
    access_token_expires_at timestamptz,
    refresh_token_expires_at timestamptz,
    scope text,
    password text,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (provider_id, account_id)
);
CREATE INDEX admin_auth_account_user_idx ON zuma.admin_auth_account(user_id);

CREATE TABLE zuma.admin_auth_verification (
    id text PRIMARY KEY,
    identifier text NOT NULL,
    value text NOT NULL,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX admin_auth_verification_identifier_idx ON zuma.admin_auth_verification(identifier);
CREATE INDEX admin_auth_verification_expiry_idx ON zuma.admin_auth_verification(expires_at);

CREATE TABLE zuma.admin_auth_rate_limit (
    id text PRIMARY KEY,
    key text NOT NULL UNIQUE,
    count integer NOT NULL CHECK (count >= 0),
    last_request bigint NOT NULL
);

-- Un vínculo administrativo, provisionado fuera del servidor web y sin registro público.
CREATE TABLE zuma.admin_identity (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    user_id text NOT NULL UNIQUE REFERENCES zuma.admin_auth_user(id) ON DELETE RESTRICT,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- Solo nombres de campos permitidos; nunca valores, cookies ni diagnósticos sin filtrar.
CREATE TABLE zuma.admin_audit_events (
    id uuid PRIMARY KEY,
    administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
    entity text NOT NULL CHECK (entity IN ('brand', 'category', 'product', 'variant')),
    entity_id uuid NOT NULL,
    operation text NOT NULL CHECK (operation IN ('create', 'update', 'activate', 'deactivate', 'publish')),
    changed_fields text[] NOT NULL CHECK (
        cardinality(changed_fields) BETWEEN 1 AND 15 AND
        changed_fields <@ ARRAY[
            'name', 'slug', 'isActive', 'brandId', 'categoryId', 'description', 'status',
            'isFeatured', 'primaryImage', 'sku', 'label', 'acquisitionCostCents',
            'regularPriceCents', 'availabilityMode'
        ]::text[]
    ),
    created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX admin_audit_events_created_idx ON zuma.admin_audit_events(created_at, id);

REVOKE ALL ON zuma.admin_auth_user, zuma.admin_auth_session, zuma.admin_auth_account,
    zuma.admin_auth_verification, zuma.admin_auth_rate_limit,
    zuma.admin_identity, zuma.admin_audit_events FROM PUBLIC;
REVOKE ALL ON zuma.admin_auth_user, zuma.admin_auth_session, zuma.admin_auth_account,
    zuma.admin_auth_verification, zuma.admin_auth_rate_limit,
    zuma.admin_identity, zuma.admin_audit_events FROM zuma_app;

-- El runtime no puede crear identidades, modificar el vínculo ni borrar auditoría.
GRANT SELECT ON zuma.admin_auth_user, zuma.admin_auth_account TO zuma_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON zuma.admin_auth_session,
    zuma.admin_auth_rate_limit TO zuma_app;
-- Recuperación y modificación de identidad deshabilitadas: verification sin permisos runtime.
GRANT SELECT ON zuma.admin_identity TO zuma_app;
GRANT SELECT, INSERT ON zuma.admin_audit_events TO zuma_app;

COMMIT;
