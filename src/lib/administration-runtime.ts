import "server-only";
import { TLSSocket } from "node:tls";
import { isDeepStrictEqual } from "node:util";
import { Pool } from "pg";
import { betterAuth } from "better-auth";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildAdministrativeAuthOptions } from "./auth.ts";
import { CatalogRepository } from "../repositories/catalog.ts";
import { withClient } from "../repositories/database.ts";
import {
  developmentAdminEnabled,
  getDevelopmentAdmin,
  administrationAccess,
} from "./development-admin.ts";
import {
  productionAdministrationEnabled,
  loadProductionRuntimeConfiguration,
} from "../config/production-runtime.ts";
import {
  assertDevelopmentRuntimeIdentity,
  DevelopmentConfigurationError,
} from "../config/development-database.ts";
import { withCommunications } from "./communications.ts";
export { administrationAccess };
export function administrationEnabled(environment = process.env) {
  return productionAdministrationEnabled(environment) || developmentAdminEnabled(environment);
}
function buildProduction() {
  const configuration = loadProductionRuntimeConfiguration(process.env);
  const pool = new Pool(configuration.poolConfig);
  pool.on("error", () => {});
  return {
    pool,
    auth: betterAuth(buildAdministrativeAuthOptions(configuration.authentication, pool, false)),
    origin: configuration.authentication.origin,
    catalog: new CatalogRepository(pool, undefined, true),
  };
}
const globalState = globalThis as typeof globalThis & {
  zumaProductionRuntime?: Promise<ReturnType<typeof buildProduction>>;
};
export async function getAdministrationRuntime() {
  if (!productionAdministrationEnabled()) {
    return getDevelopmentAdmin();
  }
  if (!globalState.zumaProductionRuntime) {
    globalState.zumaProductionRuntime = (async () => {
      const metadata = JSON.parse(
        await readFile(path.join(process.cwd(), "node_modules/better-auth/package.json"), "utf8"),
      );
      if (metadata.version !== "1.7.28") {
        throw new DevelopmentConfigurationError();
      }
      return buildProduction();
    })().catch(() => {
      globalState.zumaProductionRuntime = undefined;
      throw new DevelopmentConfigurationError();
    });
  }
  const runtime = await globalState.zumaProductionRuntime,
    configuration = loadProductionRuntimeConfiguration(process.env);
  await withClient(runtime.pool, async (client) => {
    const result = await client.query(
      `SELECT current_database() AS database,current_user AS role,current_schema() AS schema,r.rolsuper AS superuser,r.rolcreatedb AS "createDatabase",r.rolcreaterole AS "createRole",r.rolbypassrls AS "bypassRls",obj_description(n.oid,'pg_namespace') AS marker,pg_get_userbyid(n.nspowner) AS owner,s.ssl,s.version FROM pg_roles r CROSS JOIN pg_namespace n CROSS JOIN pg_stat_ssl s WHERE r.rolname=current_user AND n.nspname='zuma' AND s.pid=pg_backend_pid()`,
    );
    const row = result.rows[0],
      stream = (client as unknown as { connection?: { stream?: unknown } }).connection?.stream;
    if (
      !(stream instanceof TLSSocket) ||
      stream.getProtocol() !== "TLSv1.3" ||
      !row ||
      !isDeepStrictEqual(JSON.parse(row.marker), JSON.parse(configuration.marker)) ||
      row.owner !== "postgres" ||
      row.ssl !== true ||
      row.version !== "TLSv1.3"
    ) {
      throw new DevelopmentConfigurationError();
    }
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
  return withCommunications(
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
  );
}
