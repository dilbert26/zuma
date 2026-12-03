import {
  getAdministrationRuntime,
  administrationEnabled,
  administrationAccess,
} from "../../../../lib/administration-runtime";
import { handleAdministrativeAuth, safeJson } from "../../../../services/auth/http";
import { withClient } from "../../../../repositories/database";
import { productionAdministrationEnabled } from "../../../../config/production-runtime";
import { logAdministrationRuntimeFailure } from "../../../../lib/administration-runtime-diagnostics";
export const maxDuration = 60;

export async function POST(request: Request, context: { params: Promise<{ all: string[] }> }) {
  if (!administrationEnabled()) {
    return safeJson({ error: "No disponible" }, 404);
  }
  const operation = (await context.params).all.join("/");
  if (
    ["request-password-reset", "reset-password"].includes(operation) &&
    process.env.ZUMA_MAIL_ENABLED !== "true"
  ) {
    return safeJson({ error: "No disponible" }, 404);
  }
  if (
    ![
      "sign-in/email",
      "sign-out",
      "revoke-all",
      "request-password-reset",
      "reset-password",
    ].includes(operation)
  ) {
    return safeJson({ error: "No disponible" }, 404);
  }
  let runtime: Awaited<ReturnType<typeof getAdministrationRuntime>>;
  try {
    runtime = await getAdministrationRuntime();
  } catch (error: unknown) {
    if (productionAdministrationEnabled()) {
      logAdministrationRuntimeFailure(error);
    }
    return safeJson(
      { error: "Administración de desarrollo no disponible. Revisa la configuración local" },
      503,
    );
  }
  try {
    return await handleAdministrativeAuth(request, operation, {
      origin: runtime.origin,
      handler: (input) => runtime.auth.handler(input),
      access: (headers) => administrationAccess(runtime, headers),
      recoveryEnabled: runtime.recoveryEnabled,
      recordSecurity: runtime.securityEvents
        ? (kind, userId, email) => runtime.securityEvents!.record(kind, userId, email)
        : undefined,
      revoke: (sessionId, userId, all) =>
        withClient(runtime.pool, async (client) => {
          await client.query(
            all
              ? "DELETE FROM zuma.admin_auth_session WHERE user_id=$1"
              : "DELETE FROM zuma.admin_auth_session WHERE id=$1 AND user_id=$2",
            all ? [userId] : [sessionId, userId],
          );
        }),
      sessionExists: (sessionId, userId, all) =>
        withClient(runtime.pool, async (client) => {
          const result = await client.query<{ present: boolean }>(
            all
              ? "SELECT EXISTS(SELECT 1 FROM zuma.admin_auth_session WHERE user_id=$1) AS present"
              : "SELECT EXISTS(SELECT 1 FROM zuma.admin_auth_session WHERE id=$1 AND user_id=$2) AS present",
            all ? [userId] : [sessionId, userId],
          );
          if (typeof result.rows[0]?.present !== "boolean") {
            throw new Error("Revocación no verificable");
          }
          return result.rows[0].present;
        }),
    });
  } catch {
    return safeJson(
      { error: "Administración de desarrollo no disponible. Revisa la configuración local" },
      503,
    );
  }
}
