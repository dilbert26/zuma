-- PREPARACIÓN LOCAL. NO APLICADA. Solo emdbwbiybqbotwdtlula, contrato 3.
-- El ejecutor autorizado deberá fijar el marcador 4 en esta misma transacción,
-- después de verificar estructuras, permisos e integridad de los datos existentes.
BEGIN;
SELECT pg_advisory_xact_lock(928431, 4);
DO $$
DECLARE
  -- Huellas públicas revisadas de los archivos SQL, no credenciales.
  migration_1_sha256 constant text := '68e80acf4981335e2b9c062e8670c0afb5f2001a8958ef347895aaa7a8d32feb';
  migration_2_sha256 constant text := 'dac45a51c8eeb37476468db8296623e728acc08f4f1b6b1db8515d13e274b2aa';
  migration_3_sha256 constant text := '2393ccdce8056c221ef1b194ae30f9812d18d67369204c786fe4d1232d2facdc';
BEGIN
  IF obj_description('zuma'::regnamespace, 'pg_namespace')::jsonb IS DISTINCT FROM
    jsonb_build_object('purpose','zuma-development','projectRef','emdbwbiybqbotwdtlula',
      'contractVersion',3,'migrations',jsonb_build_object(
        '0001_catalog.sql',migration_1_sha256,
        '0002_administration_auth.sql',migration_2_sha256,
        '0003_product_photos.sql',migration_3_sha256))
  THEN RAISE EXCEPTION 'Destino o contrato de desarrollo no autorizado'; END IF;
END;
$$;
CREATE TABLE zuma.product_creation_operations (
    id uuid PRIMARY KEY,
    administrator_id text NOT NULL REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
    product_id uuid NOT NULL UNIQUE REFERENCES zuma.products(id) ON DELETE RESTRICT,
    request_sha256 text NOT NULL CHECK (request_sha256 ~ '^[a-f0-9]{64}$'),
    desired_status text NOT NULL CHECK (desired_status IN ('draft','published','disabled')),
    photo_manifest jsonb NOT NULL CHECK (
      jsonb_typeof(photo_manifest)='array' AND jsonb_array_length(photo_manifest)<=8
      AND octet_length(photo_manifest::text)<=16384
    ),
    state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','completed')),
    transfer_token uuid,
    transfer_expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    completed_at timestamptz,
    CHECK ((state='completed') = (completed_at IS NOT NULL)),
    CHECK ((transfer_token IS NULL) = (transfer_expires_at IS NULL)),
    CHECK (state='pending' OR transfer_token IS NULL),
    CHECK (transfer_expires_at IS NULL OR transfer_expires_at>created_at),
    CHECK (updated_at>=created_at AND (completed_at IS NULL OR completed_at>=created_at))
);
CREATE INDEX product_creation_operations_pending_idx
    ON zuma.product_creation_operations(administrator_id,created_at) WHERE state='pending';
REVOKE ALL ON zuma.product_creation_operations FROM PUBLIC, zuma_app;
GRANT SELECT ON zuma.product_creation_operations TO zuma_app;
GRANT INSERT(id,administrator_id,product_id,request_sha256,desired_status,photo_manifest)
    ON zuma.product_creation_operations TO zuma_app;
GRANT UPDATE(state,updated_at,completed_at,transfer_token,transfer_expires_at)
    ON zuma.product_creation_operations TO zuma_app;
COMMIT;
