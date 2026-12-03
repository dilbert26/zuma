import "server-only";
import { TLSSocket } from "node:tls";
import { isDeepStrictEqual } from "node:util";
import { Pool } from "pg";
import { betterAuth } from "better-auth";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildAdministrativeAuthOptions } from "./auth.ts";
import { CatalogRepository } from "../repositories/catalog.ts";
import {
  developmentAdminEnabled,
  getDevelopmentAdmin,
  administrationAccess,
} from "./development-admin.ts";
import {
  productionAdministrationEnabled,
  loadProductionRuntimeConfiguration,
  ProductionRuntimeConfigurationError,
} from "../config/production-runtime.ts";
import { assertDevelopmentRuntimeIdentity } from "../config/development-database.ts";
import { withCommunications } from "./communications.ts";
import {
  AdministrationRuntimeDiagnosticError,
  atAdministrationRuntimeStage,
  logProductionRuntimeUsernameClassification,
} from "./administration-runtime-diagnostics.ts";
export { administrationAccess };
export function administrationEnabled(environment = process.env) {
  return productionAdministrationEnabled(environment) || developmentAdminEnabled(environment);
}
async function buildProduction(
  configuration: ReturnType<typeof loadProductionRuntimeConfiguration>,
) {
  const pool = await atAdministrationRuntimeStage(
    "runtime_pool_initialization",
    () => new Pool(configuration.poolConfig),
  );
  pool.on("error", () => {});
  try {
    const auth = await atAdministrationRuntimeStage("better_auth_initialization", () =>
      betterAuth(buildAdministrativeAuthOptions(configuration.authentication, pool, false)),
    );
    const catalog = await atAdministrationRuntimeStage(
      "catalog_repository_initialization",
      () => new CatalogRepository(pool, undefined, true),
    );
    return { pool, auth, origin: configuration.authentication.origin, catalog };
  } catch (error) {
    await pool.end().catch(() => {});
    throw error;
  }
}
const globalState = globalThis as typeof globalThis & {
  zumaProductionRuntime?: Promise<Awaited<ReturnType<typeof buildProduction>>>;
  zumaProductionUsernameClassificationLogged?: boolean;
};
type ProductionIdentityRow = {
  database: string;
  role: string;
  schema: string;
  superuser: boolean;
  createDatabase: boolean;
  createRole: boolean;
  bypassRls: boolean;
  marker: string;
  owner: string;
  ssl: boolean;
  version: string;
};
export async function getAdministrationRuntime() {
  if (!productionAdministrationEnabled()) {
    return getDevelopmentAdmin();
  }
  let configuration: ReturnType<typeof loadProductionRuntimeConfiguration>;
  try {
    configuration = loadProductionRuntimeConfiguration(process.env);
  } catch (error) {
    if (error instanceof ProductionRuntimeConfigurationError) {
      throw new AdministrationRuntimeDiagnosticError(error.code, error.usernameDiagnostic);
    }
    throw new AdministrationRuntimeDiagnosticError("production_configuration_unknown");
  }
  if (!globalState.zumaProductionUsernameClassificationLogged) {
    logProductionRuntimeUsernameClassification(configuration.usernameClassification);
    globalState.zumaProductionUsernameClassificationLogged = true;
  }
  if (!globalState.zumaProductionRuntime) {
    globalState.zumaProductionRuntime = (async () => {
      await atAdministrationRuntimeStage("better_auth_package_check", async () => {
        const metadata = JSON.parse(
          await readFile(path.join(process.cwd(), "node_modules/better-auth/package.json"), "utf8"),
        );
        if (metadata.version !== "1.7.28") {
          throw new Error("Version de Better Auth no autorizada");
        }
      });
      return buildProduction(configuration);
    })().catch((error: unknown) => {
      globalState.zumaProductionRuntime = undefined;
      if (error instanceof AdministrationRuntimeDiagnosticError) {
        throw error;
      }
      throw new AdministrationRuntimeDiagnosticError("runtime_initialization_unknown");
    });
  }
  const runtime = await globalState.zumaProductionRuntime;
  const client = await atAdministrationRuntimeStage("postgres_connection_acquire", () =>
    runtime.pool.connect(),
  );
  let identity: {
    row: ProductionIdentityRow | undefined;
    stream: unknown;
  };
  try {
    identity = await atAdministrationRuntimeStage("postgres_identity_query", async () => {
      const result = await client.query<ProductionIdentityRow>(
        `SELECT current_database() AS database,current_user AS role,current_schema() AS schema,r.rolsuper AS superuser,r.rolcreatedb AS "createDatabase",r.rolcreaterole AS "createRole",r.rolbypassrls AS "bypassRls",obj_description(n.oid,'pg_namespace') AS marker,pg_get_userbyid(n.nspowner) AS owner,s.ssl,s.version FROM pg_roles r CROSS JOIN pg_namespace n CROSS JOIN pg_stat_ssl s WHERE r.rolname=current_user AND n.nspname='zuma' AND s.pid=pg_backend_pid()`,
      );
      return {
        row: result.rows[0],
        stream: (client as unknown as { connection?: { stream?: unknown } }).connection?.stream,
      };
    });
  } finally {
    client.release();
  }
  if (!identity.row) {
    throw new AdministrationRuntimeDiagnosticError("postgres_identity_query");
  }
  const { row, stream } = identity;
  await atAdministrationRuntimeStage("postgres_tls_or_contract_validation", () => {
    if (
      !(stream instanceof TLSSocket) ||
      stream.getProtocol() !== "TLSv1.3" ||
      !row ||
      !isDeepStrictEqual(JSON.parse(row.marker), JSON.parse(configuration.marker)) ||
      row.owner !== "postgres" ||
      row.ssl !== true ||
      row.version !== "TLSv1.3"
    ) {
      throw new Error("Identidad, TLS o contrato de producción no válido");
    }
  });
  await atAdministrationRuntimeStage("postgres_role_policy_validation", () => {
    assertDevelopmentRuntimeIdentity(
      {
        database: row.database,
        role: row.role,
        schema: row.schema,
        superuser: row.superuser,
        createDatabase: row.createDatabase,
        createRole: row.createRole,
        bypassRls: row.bypassRls,
      },
      stream,
    );
  });
  return atAdministrationRuntimeStage("communications_initialization", () =>
    withCommunications(
      {
        ...runtime,
        photosEnabled: true,
        creationEnabled: true,
        commerceEnabled: true,
        controlsEnabled: true,
        communicationsEnabled: true,
      },
      configuration.authentication.signingKey,
      false,
      true,
    ),
  );
}
