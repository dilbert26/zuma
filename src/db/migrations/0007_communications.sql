-- Recuperación oficial de Better Auth y avisos transaccionales, sin activar proveedores.
BEGIN;
SELECT pg_advisory_xact_lock(928431,7);
DO $$ BEGIN
 IF obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'projectRef' IS DISTINCT FROM 'emdbwbiybqbotwdtlula'
 OR obj_description('zuma'::regnamespace,'pg_namespace')::jsonb->>'contractVersion' IS DISTINCT FROM '6'
 THEN RAISE EXCEPTION 'Contrato de desarrollo no autorizado'; END IF;
END $$;

CREATE TABLE zuma.admin_security_events (
 id uuid PRIMARY KEY,
 administrator_id text REFERENCES zuma.admin_identity(user_id) ON DELETE RESTRICT,
 kind text NOT NULL CHECK(kind IN ('login_success','login_failure','logout','revocation','password_changed')),
 subject_sha256 text CHECK(subject_sha256 IS NULL OR subject_sha256 ~ '^[a-f0-9]{64}$'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX admin_security_events_created_idx ON zuma.admin_security_events(created_at DESC,id);
REVOKE ALL ON zuma.admin_security_events FROM PUBLIC,zuma_app;
GRANT SELECT,INSERT ON zuma.admin_security_events TO zuma_app;

GRANT UPDATE(password,updated_at) ON zuma.admin_auth_account TO zuma_app;
GRANT SELECT,INSERT,DELETE ON zuma.admin_auth_verification TO zuma_app;
CREATE FUNCTION zuma.record_password_change() RETURNS trigger LANGUAGE plpgsql
 SECURITY INVOKER SET search_path=pg_catalog,zuma AS $$
BEGIN
 IF NEW.password IS DISTINCT FROM OLD.password AND EXISTS(SELECT 1 FROM zuma.admin_identity WHERE user_id=NEW.user_id) THEN
   INSERT INTO zuma.admin_security_events(id,administrator_id,kind)
   VALUES(pg_catalog.gen_random_uuid(),NEW.user_id,'password_changed');
 END IF;
 RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION zuma.record_password_change() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION zuma.record_password_change() TO zuma_app;
CREATE TRIGGER admin_auth_account_password_audit AFTER UPDATE OF password ON zuma.admin_auth_account
 FOR EACH ROW EXECUTE FUNCTION zuma.record_password_change();

ALTER TABLE zuma.notification_outbox
 ADD COLUMN lease_id uuid,
 ADD COLUMN lease_until timestamptz,
 ADD COLUMN first_attempt_at timestamptz,
 ADD COLUMN message jsonb CHECK(message IS NULL OR (jsonb_typeof(message)='object' AND octet_length(message::text)<=131072)),
 ADD COLUMN provider_id uuid,
 ADD COLUMN retry_expired boolean NOT NULL DEFAULT false,
 ADD CONSTRAINT notification_lease_pair CHECK((lease_id IS NULL)=(lease_until IS NULL));
GRANT UPDATE(lease_id,lease_until,first_attempt_at,message,provider_id,retry_expired) ON zuma.notification_outbox TO zuma_app;
COMMIT;
