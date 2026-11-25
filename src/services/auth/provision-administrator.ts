import "server-only";
import { randomUUID } from "node:crypto";
import { hashPassword, verifyPassword } from "better-auth/crypto";
import { z } from "zod";
import { DEVELOPMENT_PROJECT_REF } from "../../config/development-database.ts";
import { administratorLoginSchema } from "../../schemas/auth.ts";

// Contrato revisado de las migraciones; nunca se calcula a partir de la base remota.
export const PROVISIONING_MARKER = JSON.stringify({
  purpose: "zuma-development",
  projectRef: DEVELOPMENT_PROJECT_REF,
  contractVersion: 2,
  migrations: {
    "0001_catalog.sql": "68e80acf4981335e2b9c062e8670c0afb5f2001a8958ef347895aaa7a8d32feb",
    "0002_administration_auth.sql":
      "dac45a51c8eeb37476468db8296623e728acc08f4f1b6b1db8515d13e274b2aa",
  },
});

const authTables = [
  "admin_audit_events",
  "admin_auth_account",
  "admin_auth_rate_limit",
  "admin_auth_session",
  "admin_auth_user",
  "admin_auth_verification",
  "admin_identity",
];
const tables = [...authTables, "brands", "categories", "product_variants", "products"].sort();
const credentialsSchema = z.strictObject({
  email: z.string(),
  password: z.string(),
  confirmation: z.string(),
});
const configurationSchema = z.strictObject({
  projectRef: z.literal(DEVELOPMENT_PROJECT_REF),
  connectionUrl: z.string().min(1).max(4096),
  ca: z.string().min(1).max(65536),
});

export class ProvisioningError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super("Aprovisionamiento bloqueado");
    this.reason = reason;
  }
}

/** Los errores solo contienen motivos constantes; no propagar issues con entradas. */
export function parseProvisioningEmail(value: unknown): string {
  const parsed = administratorLoginSchema.shape.email.safeParse(value);
  requireCondition(parsed.success, "email_invalid");
  return parsed.data;
}

export function parseProvisioningPassword(value: unknown): string {
  requireCondition(typeof value === "string", "credentials_invalid");
  // Better Auth 1.7.28 limita con String.length; no ampliar ese máximo.
  requireCondition(value.length <= 128, "password_too_long");
  const parsed = administratorLoginSchema.shape.password.safeParse(value);
  requireCondition(parsed.success, "password_too_short");
  return value;
}

export function parseProvisioningConfirmation(value: unknown, password: string): string {
  requireCondition(typeof value === "string", "credentials_invalid");
  requireCondition(value === password, "password_confirmation_mismatch");
  return value;
}
function requireCondition(value: unknown, reason: string): asserts value {
  if (!value) {
    throw new ProvisioningError(reason);
  }
}

/** Solo configuración: no lee entorno, archivos ni abre conexiones. */
export function provisioningConnectionConfig(input: unknown) {
  const parsed = configurationSchema.safeParse(input);
  requireCondition(parsed.success, "configuration_invalid");
  try {
    const { ca } = parsed.data;
    const url = new URL(parsed.data.connectionUrl);
    const user = decodeURIComponent(url.username);
    const password = decodeURIComponent(url.password);
    const direct =
      url.hostname === `db.${DEVELOPMENT_PROJECT_REF}.supabase.co` && user === "postgres";
    const session =
      /^[a-z0-9-]+\.pooler\.supabase\.com$/.test(url.hostname) &&
      user === `postgres.${DEVELOPMENT_PROJECT_REF}`;
    requireCondition(
      ["postgres:", "postgresql:"].includes(url.protocol) &&
        url.port === "5432" &&
        url.pathname === "/postgres" &&
        !url.search &&
        !url.hash &&
        password &&
        !/[\x00-\x1f\x7f]/.test(password) &&
        (direct || session) &&
        /^-----BEGIN CERTIFICATE-----\r?\n/.test(ca) &&
        ca.trimEnd().endsWith("-----END CERTIFICATE-----") &&
        !ca.includes("PRIVATE KEY"),
      "configuration_invalid",
    );
    return {
      host: url.hostname,
      port: 5432,
      database: "postgres",
      user,
      password,
      ssl: { ca, rejectUnauthorized: true as const },
      connectionTimeoutMillis: 10000,
      query_timeout: 15000,
      application_name: "zuma_private_administrator_provisioning",
    };
  } catch {
    throw new ProvisioningError("configuration_invalid");
  }
}

type ConnectionOptions = ReturnType<typeof provisioningConnectionConfig>;
type Row = Record<string, unknown>;
export interface ProvisioningClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(
    text: string,
    values?: unknown[],
  ): Promise<{
    rows: Row[];
    rowCount: number | null;
    command: string;
  }>;
  transport(): {
    host: string;
    port: number;
    user: string;
    database: string;
    encrypted: boolean;
    authorized: boolean;
    protocol: string | null;
  };
}

async function verifyDestination(client: ProvisioningClient, expected: ConnectionOptions) {
  const channel = client.transport();
  requireCondition(
    channel.host === expected.host &&
      channel.port === expected.port &&
      channel.user === expected.user &&
      channel.database === expected.database &&
      channel.encrypted === true &&
      channel.authorized === true &&
      channel.protocol === "TLSv1.3",
    "destination_or_client_tls_unverified",
  );
  const result = await client.query(`SELECT current_database() AS database,current_user AS role,
    obj_description(n.oid,'pg_namespace') AS marker,pg_get_userbyid(n.nspowner) AS owner,
    s.ssl,s.version FROM pg_namespace n
    JOIN pg_stat_ssl s ON s.pid=pg_backend_pid() WHERE n.nspname='zuma'`);
  const row = result.rows[0];
  requireCondition(
    result.rows.length === 1 &&
      row.database === "postgres" &&
      row.role === "postgres" &&
      row.marker === PROVISIONING_MARKER &&
      row.owner === "postgres" &&
      row.ssl === true &&
      row.version === "TLSv1.3",
    "destination_schema_or_upstream_tls_unverified",
  );
}

async function verifyPermissions(client: ProvisioningClient) {
  const role = (
    await client.query(`SELECT rolsuper,rolcreatedb,rolcreaterole,rolreplication,rolbypassrls,
      rolinherit,rolcanlogin,
      (SELECT count(*)::integer FROM pg_auth_members WHERE member=r.oid) AS memberships,
      has_schema_privilege(r.oid,'zuma','USAGE') AS usage,
      has_schema_privilege(r.oid,'zuma','CREATE') AS create_schema
      FROM pg_roles r WHERE rolname='zuma_app'`)
  ).rows;
  requireCondition(
    role.length === 1 &&
      role[0].rolcanlogin === true &&
      role[0].usage === true &&
      role[0].memberships === 0 &&
      [
        "rolsuper",
        "rolcreatedb",
        "rolcreaterole",
        "rolreplication",
        "rolbypassrls",
        "rolinherit",
        "create_schema",
      ].every((key) => role[0][key] === false),
    "runtime_role_unverified",
  );
  const permissions = (
    await client.query(`SELECT c.relname AS name,c.relkind,pg_get_userbyid(c.relowner) AS owner,
      ARRAY(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE',
        'REFERENCES','TRIGGER','MAINTAIN']) p WHERE has_table_privilege('zuma_app',c.oid,p)
        OR CASE WHEN p IN ('SELECT','INSERT','UPDATE','REFERENCES')
          THEN has_any_column_privilege('zuma_app',c.oid,p) ELSE false END
        ORDER BY p) AS privileges,
      has_table_privilege(current_user,c.oid,'SELECT') AS can_read,
      has_table_privilege(current_user,c.oid,'INSERT') AS can_insert
      FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='zuma' AND c.relkind IN ('r','p','v','m','f') ORDER BY c.relname`)
  ).rows;
  requireCondition(
    permissions.length === tables.length &&
      permissions.every((row, index) => {
        const name = tables[index];
        const expected = !authTables.includes(name)
          ? ["INSERT", "SELECT", "UPDATE"]
          : ["admin_auth_session", "admin_auth_rate_limit"].includes(name)
            ? ["DELETE", "INSERT", "SELECT", "UPDATE"]
            : name === "admin_audit_events"
              ? ["INSERT", "SELECT"]
              : name === "admin_auth_verification"
                ? []
                : ["SELECT"];
        return (
          row.name === name &&
          row.relkind === "r" &&
          row.owner === "postgres" &&
          row.can_read === true &&
          (!authTables.includes(name) || row.can_insert === true) &&
          JSON.stringify(row.privileges) === JSON.stringify(expected)
        );
      }),
    "table_permissions_unverified",
  );
}

async function requireEmptyAuthentication(client: ProvisioningClient) {
  // Identificadores constantes revisados; nunca proceden de entradas externas.
  for (const table of authTables) {
    const result = await client.query(`SELECT count(*)::text AS count FROM zuma.${table}`);
    requireCondition(result.rows[0]?.count === "0", "authentication_not_empty");
  }
}

/** Sin HTTP ni adaptadores internos de Better Auth. Nunca retorna datos personales o hashes. */
export async function provisionAdministrator(
  configuration: unknown,
  credentials: unknown,
  createClient: (options: ConnectionOptions) => ProvisioningClient,
) {
  let client: ProvisioningClient | undefined;
  let transaction = false;
  let commitAttempted = false;
  let commitConfirmed = false;
  let rollbackConfirmed = false;
  let connectionAttempted = false;
  let connectionOpened = false;
  let connectionClosed: boolean | null = null;
  let reason = "provisioning_failed";
  try {
    const options = provisioningConnectionConfig(configuration);
    const parsed = credentialsSchema.safeParse(credentials);
    requireCondition(parsed.success, "credentials_invalid");
    const email = parseProvisioningEmail(parsed.data.email);
    const password = parseProvisioningPassword(parsed.data.password);
    parseProvisioningConfirmation(parsed.data.confirmation, password);
    // Hash/verificación oficiales. Nunca construir o registrar manualmente su formato.
    const passwordHash = await hashPassword(password);
    requireCondition(
      await verifyPassword({ hash: passwordHash, password }),
      "password_hash_unverified",
    );
    client = createClient(options);
    connectionAttempted = true;
    await client.connect();
    connectionOpened = true;
    await verifyDestination(client, options);
    await client.query("BEGIN");
    transaction = true;
    await client.query("SET LOCAL lock_timeout = '3s'");
    await client.query("SET LOCAL statement_timeout = '15s'");
    await client.query("SET LOCAL idle_in_transaction_session_timeout = '30s'");
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(1886745715,3) AS acquired");
    requireCondition(lock.rows[0]?.acquired === true, "provisioning_already_running");
    await verifyDestination(client, options);
    await client.query(`LOCK TABLE zuma.admin_auth_user,zuma.admin_auth_account,
      zuma.admin_identity,zuma.admin_auth_session,zuma.admin_auth_rate_limit,
      zuma.admin_auth_verification,zuma.admin_audit_events IN SHARE ROW EXCLUSIVE MODE`);
    await verifyPermissions(client);
    await requireEmptyAuthentication(client);
    const userId = randomUUID();
    const accountId = randomUUID();
    const inserts: [string, unknown[]][] = [
      [
        `INSERT INTO zuma.admin_auth_user (id,name,email,email_verified)
         VALUES ($1,$2,$3,false)`,
        [userId, "Administrador de Zuma", email],
      ],
      [
        `INSERT INTO zuma.admin_auth_account (id,account_id,provider_id,user_id,password)
         VALUES ($1,$2,'credential',$2,$3)`,
        [accountId, userId, passwordHash],
      ],
      [
        "INSERT INTO zuma.admin_identity (singleton,user_id,enabled) VALUES (true,$1,true)",
        [userId],
      ],
    ];
    for (const [text, values] of inserts) {
      await verifyDestination(client, options);
      const inserted = await client.query(text, values);
      requireCondition(
        inserted.command === "INSERT" && inserted.rowCount === 1,
        "insert_incomplete",
      );
    }
    const linked = await client.query(
      `SELECT count(*)::text AS count FROM zuma.admin_auth_user u
       JOIN zuma.admin_auth_account a ON a.user_id=u.id
       JOIN zuma.admin_identity i ON i.user_id=u.id
       WHERE u.id=$1 AND u.email=$2 AND u.email_verified=false
       AND a.id=$3 AND a.provider_id='credential' AND a.account_id=u.id
       AND a.password=$4 AND i.singleton=true AND i.enabled=true`,
      [userId, email, accountId, passwordHash],
    );
    requireCondition(linked.rows[0]?.count === "1", "administrator_binding_unverified");
    for (const table of authTables) {
      const expected = ["admin_auth_user", "admin_auth_account", "admin_identity"].includes(table)
        ? "1"
        : "0";
      const count = await client.query(`SELECT count(*)::text AS count FROM zuma.${table}`);
      requireCondition(count.rows[0]?.count === expected, "final_counts_unverified");
    }
    await verifyPermissions(client);
    await verifyDestination(client, options);
    commitAttempted = true;
    const committed = await client.query("COMMIT");
    requireCondition(committed.command === "COMMIT", "commit_unconfirmed");
    commitConfirmed = true;
    transaction = false;
    reason = "administrator_provisioned";
  } catch (error) {
    reason = commitAttempted
      ? "commit_outcome_uncertain"
      : error instanceof ProvisioningError
        ? error.reason
        : "provisioning_failed";
    if (transaction && !commitAttempted && client) {
      try {
        const rollback = await client.query("ROLLBACK");
        rollbackConfirmed = rollback.command === "ROLLBACK";
      } catch {
        rollbackConfirmed = false;
      }
    }
  } finally {
    if (client) {
      try {
        await client.end();
        connectionClosed = true;
      } catch {
        connectionClosed = false;
      }
    }
  }
  return {
    code: commitConfirmed && connectionClosed ? 0 : 2,
    reason: commitConfirmed && !connectionClosed ? "committed_cleanup_failed" : reason,
    projectRef: DEVELOPMENT_PROJECT_REF,
    commitAttempted,
    commitConfirmed,
    rollbackConfirmed,
    connectionAttempted,
    connectionOpened,
    connectionClosed,
  };
}
