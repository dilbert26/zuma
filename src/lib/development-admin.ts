import "server-only";
import { TLSSocket } from "node:tls";
import { betterAuth } from "better-auth";
import { Pool } from "pg";
import { loadDevelopmentRuntimeConfiguration } from "../config/development-runtime.ts";
import {
  assertDevelopmentRuntimeIdentity,
  DevelopmentConfigurationError,
} from "../config/development-database.ts";
import { buildDevelopmentAuthOptions } from "./auth.ts";
import {
  DEVELOPMENT_SCHEMA_MARKER,
  DEVELOPMENT_PHOTO_SCHEMA_MARKER,
  DEVELOPMENT_CREATION_SCHEMA_MARKER,
  DEVELOPMENT_COMMERCE_SCHEMA_MARKER,
  DEVELOPMENT_CONTROLS_SCHEMA_MARKER,
  DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER,
} from "../config/development-schema.ts";
import { CatalogRepository } from "../repositories/catalog.ts";
import { readAdministratorBinding } from "../repositories/administration.ts";
import { withClient } from "../repositories/database.ts";
import type { AdministrationAccess } from "../types/administration.ts";
import { readDevelopmentFile } from "./development-files.ts";
import { withCommunications, type CommunicationCapabilities } from "./communications.ts";

export function developmentAdminEnabled(environment = process.env): boolean {
  return (
    environment.NODE_ENV === "development" &&
    environment.ZUMA_ADMIN_ENABLED === "true" &&
    !environment.VERCEL
  );
}

function buildRuntime(configuration: ReturnType<typeof loadDevelopmentRuntimeConfiguration>) {
  const pool = new Pool(configuration.poolConfig);
  // Nunca publicar el error original de pg: puede contener datos de conexión.
  pool.on("error", () => {});
  const auth = betterAuth(
    buildDevelopmentAuthOptions(configuration.authentication, configuration.database, pool),
  );
  return {
    pool,
    auth,
    origin: configuration.authentication.origin.replace(/\/$/, ""),
    catalog: new CatalogRepository(pool),
  };
}
type Runtime = ReturnType<typeof buildRuntime>;
const state = globalThis as typeof globalThis & { zumaDevelopmentRuntime?: Promise<Runtime> };

/** Se ejecuta antes de cada operación, nunca durante la compilación ni en Vercel. */
export async function getDevelopmentAdmin(): Promise<
  Runtime &
    CommunicationCapabilities & {
      photosEnabled: boolean;
      creationEnabled: boolean;
      commerceEnabled: boolean;
      controlsEnabled: boolean;
      communicationsEnabled: boolean;
    }
> {
  if (!developmentAdminEnabled()) {
    throw new DevelopmentConfigurationError();
  }
  if (!state.zumaDevelopmentRuntime) {
    state.zumaDevelopmentRuntime = (async () => {
      const metadata = JSON.parse(
        await readDevelopmentFile(process.cwd(), "node_modules/better-auth/package.json", 65536),
      );
      if (metadata.version !== "1.7.28") {
        throw new DevelopmentConfigurationError();
      }
      const ca = await readDevelopmentFile(
        process.cwd(),
        ".secrets/zuma-development-ca.crt",
        65536,
      );
      return buildRuntime(loadDevelopmentRuntimeConfiguration(process.env, ca));
    })().catch(() => {
      state.zumaDevelopmentRuntime = undefined;
      throw new DevelopmentConfigurationError();
    });
  }
  const runtime = await state.zumaDevelopmentRuntime;
  let photosEnabled = false;
  let creationEnabled = false;
  let commerceEnabled = false;
  let controlsEnabled = false;
  let communicationsEnabled = false;
  await withClient(runtime.pool, async (client) => {
    const result = await client.query(`SELECT current_database() AS database,current_user AS role,
      current_schema() AS schema,r.rolsuper AS superuser,r.rolcreatedb AS "createDatabase",
      r.rolcreaterole AS "createRole",r.rolbypassrls AS "bypassRls",
      obj_description(n.oid,'pg_namespace') AS marker,pg_get_userbyid(n.nspowner) AS owner,
      s.ssl,s.version FROM pg_roles r CROSS JOIN pg_namespace n CROSS JOIN pg_stat_ssl s
      WHERE r.rolname=current_user AND n.nspname='zuma' AND s.pid=pg_backend_pid()`);
    const row = result.rows[0];
    const stream = (client as unknown as { connection?: { stream?: unknown } }).connection?.stream;
    if (
      !(stream instanceof TLSSocket) ||
      stream.getProtocol() !== "TLSv1.3" ||
      !row ||
      ![
        DEVELOPMENT_SCHEMA_MARKER,
        DEVELOPMENT_PHOTO_SCHEMA_MARKER,
        DEVELOPMENT_CREATION_SCHEMA_MARKER,
        DEVELOPMENT_COMMERCE_SCHEMA_MARKER,
        DEVELOPMENT_CONTROLS_SCHEMA_MARKER,
        DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER,
      ].includes(row.marker) ||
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
    communicationsEnabled = row.marker === DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER;
    controlsEnabled = row.marker === DEVELOPMENT_CONTROLS_SCHEMA_MARKER || communicationsEnabled;
    commerceEnabled = row.marker === DEVELOPMENT_COMMERCE_SCHEMA_MARKER || controlsEnabled;
    creationEnabled = row.marker === DEVELOPMENT_CREATION_SCHEMA_MARKER || commerceEnabled;
    photosEnabled = row.marker === DEVELOPMENT_PHOTO_SCHEMA_MARKER || creationEnabled;
  });
  return withCommunications(
    {
      ...runtime,
      photosEnabled,
      creationEnabled,
      commerceEnabled,
      controlsEnabled,
      communicationsEnabled,
      catalog: new CatalogRepository(runtime.pool, undefined, photosEnabled),
    },
    process.env.ZUMA_DEV_AUTH_SECRET ?? "",
    true,
    communicationsEnabled,
  );
}

export function administrationAccess(runtime: Runtime, headers: Headers): AdministrationAccess {
  return {
    readSession: () =>
      runtime.auth.api.getSession({ headers, query: { disableCookieCache: true } }),
    readBinding: (userId) =>
      withClient(runtime.pool, (client) => readAdministratorBinding(client, userId)),
  };
}
