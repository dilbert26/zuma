-- REVISABLE, NO APLICADA. Solo zuma-development / emdbwbiybqbotwdtlula.
-- Requiere contrato 2 verificado, rol de migraciones y autorización del propietario.
-- El ejecutor autorizado verificará la huella y actualizará el marcador a contrato 3
-- dentro de esta misma transacción. No toca storage ni crea buckets o políticas.
BEGIN;
SELECT pg_advisory_xact_lock(928431, 3);
DO $$
BEGIN
  IF obj_description('zuma'::regnamespace, 'pg_namespace')::jsonb IS DISTINCT FROM
    jsonb_build_object(
      'purpose', 'zuma-development',
      'projectRef', 'emdbwbiybqbotwdtlula',
      'contractVersion', 2,
      'migrations', jsonb_build_object(
        '0001_catalog.sql',
        '68e80acf4981335e2b9c062e8670c0afb5f2001a8958ef347895aaa7a8d32feb',
        '0002_administration_auth.sql',
        'dac45a51c8eeb37476468db8296623e728acc08f4f1b6b1db8515d13e274b2aa'
      )
    )
  THEN RAISE EXCEPTION 'Destino o contrato de desarrollo no autorizado'; END IF;
END;
$$;
CREATE TABLE zuma.product_photos (
    id uuid PRIMARY KEY,
    product_id uuid NOT NULL REFERENCES zuma.products(id) ON DELETE RESTRICT,
    administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
    object_key text NOT NULL UNIQUE CHECK (
      object_key = 'products/' || product_id::text || '/' || id::text || '.webp'
    ),
    sha256 text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
    bytes integer NOT NULL CHECK (bytes BETWEEN 1 AND 5000000),
    width integer NOT NULL CHECK (width BETWEEN 1 AND 2048),
    height integer NOT NULL CHECK (height BETWEEN 1 AND 2048),
    alt text NOT NULL CHECK (char_length(alt) BETWEEN 1 AND 200 AND alt=btrim(alt) AND alt ~ '[^[:space:]]' AND alt !~ '[[:cntrl:]]'),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','attached','deleting')),
    position smallint CHECK (position BETWEEN 0 AND 7),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK ((state='attached') = (position IS NOT NULL)),
    UNIQUE (product_id,position) DEFERRABLE INITIALLY DEFERRED
);
CREATE INDEX product_photos_product_state_idx ON zuma.product_photos(product_id,state);
CREATE INDEX product_photos_pending_idx ON zuma.product_photos(state,created_at);
REVOKE ALL ON zuma.product_photos FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON zuma.product_photos TO zuma_app;
-- El máximo de ocho registros se serializa bloqueando el producto en la aplicación.
COMMIT;
