import "server-only";
import type { BetterAuthOptions } from "better-auth";
import { Pool } from "pg";
import { administrativeSessionExpiry } from "../services/auth/session-policy.ts";
import {
  developmentPoolConfig,
  DevelopmentConfigurationError,
} from "../config/development-database.ts";
import {
  ADMIN_FRESH_SECONDS,
  ADMIN_SESSION_SECONDS,
  developmentAuthenticationSchema,
} from "../schemas/auth.ts";

/**
 * Configuración únicamente. No crea una instancia Better Auth ni conecta el pool.
 * Antes de activarla en 3.2 se debe verificar la identidad real de la conexión.
 */
export function buildDevelopmentAuthOptions(
  authentication: unknown,
  databaseInput: unknown,
  database: Pool,
): BetterAuthOptions {
  const parsed = developmentAuthenticationSchema.safeParse(authentication);
  if (!parsed.success) {
    throw new DevelopmentConfigurationError();
  }
  const expected = developmentPoolConfig(databaseInput);
  const actual = database?.options;
  if (
    !(database instanceof Pool) ||
    !actual ||
    actual.connectionString !== undefined ||
    actual.host !== expected.host ||
    actual.port !== expected.port ||
    actual.database !== expected.database ||
    actual.user !== expected.user ||
    actual.password !== expected.password ||
    actual.options !== expected.options ||
    actual.max !== expected.max ||
    actual.connectionTimeoutMillis !== expected.connectionTimeoutMillis ||
    actual.idleTimeoutMillis !== expected.idleTimeoutMillis ||
    typeof actual.ssl !== "object" ||
    !actual.ssl ||
    Object.keys(actual.ssl).sort().join(",") !== "ca,rejectUnauthorized" ||
    actual.ssl.rejectUnauthorized !== true ||
    actual.ssl.ca !== (typeof expected.ssl === "object" ? expected.ssl.ca : undefined)
  ) {
    throw new DevelopmentConfigurationError();
  }
  return buildAdministrativeAuthOptions(parsed.data, database, true);
}

/** Invocado únicamente después de validar destino, pool y configuración de su entorno. */
export function buildAdministrativeAuthOptions(
  authentication: { origin: string; signingKey: string },
  database: Pool,
  development: boolean,
  recovery?: Pick<
    NonNullable<BetterAuthOptions["emailAndPassword"]>,
    "sendResetPassword" | "onPasswordReset"
  >,
): BetterAuthOptions {
  const origin = new URL(authentication.origin).origin;
  const { sendResetPassword, onPasswordReset } = recovery ?? {};
  const secure = origin.startsWith("https:");
  if (!development && (!secure || authentication.origin !== origin)) {
    throw new DevelopmentConfigurationError();
  }
  return {
    appName: development ? "Zuma Administración · Desarrollo" : "Zuma Administración",
    baseURL: origin,
    basePath: "/api/auth",
    secret: authentication.signingKey,
    database,
    trustedOrigins: [origin],
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 15,
      maxPasswordLength: 128,
      autoSignIn: false,
      revokeSessionsOnPasswordReset: true,
      ...(recovery
        ? {
            sendResetPassword,
            onPasswordReset,
            resetPasswordTokenExpiresIn: 900,
          }
        : {}),
    },
    user: {
      modelName: "admin_auth_user",
      fields: { emailVerified: "email_verified", createdAt: "created_at", updatedAt: "updated_at" },
      changeEmail: { enabled: false },
      deleteUser: { enabled: false },
    },
    session: {
      modelName: "admin_auth_session",
      fields: {
        userId: "user_id",
        expiresAt: "expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
        ipAddress: "ip_address",
        userAgent: "user_agent",
      },
      expiresIn: ADMIN_SESSION_SECONDS,
      disableSessionRefresh: true,
      freshAge: ADMIN_FRESH_SECONDS,
      cookieCache: { enabled: false },
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => ({
            data: { expiresAt: administrativeSessionExpiry(session) },
          }),
        },
      },
    },
    account: {
      modelName: "admin_auth_account",
      fields: {
        userId: "user_id",
        accountId: "account_id",
        providerId: "provider_id",
        accessToken: "access_token",
        refreshToken: "refresh_token",
        idToken: "id_token",
        accessTokenExpiresAt: "access_token_expires_at",
        refreshTokenExpiresAt: "refresh_token_expires_at",
        createdAt: "created_at",
        updatedAt: "updated_at",
      },
      accountLinking: { enabled: false },
    },
    verification: {
      modelName: "admin_auth_verification",
      fields: { expiresAt: "expires_at", createdAt: "created_at", updatedAt: "updated_at" },
    },
    rateLimit: {
      enabled: true,
      storage: "database",
      modelName: "admin_auth_rate_limit",
      fields: { lastRequest: "last_request" },
      window: 60,
      max: 30,
      customRules: {
        "/sign-in/email": { window: 60, max: 5 },
        "/request-password-reset": { window: 900, max: 3 },
        "/reset-password": { window: 900, max: 5 },
      },
    },
    advanced: {
      cookiePrefix: development ? "zuma-admin-development" : "zuma-admin",
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, secure, sameSite: "lax", path: "/" },
      disableCSRFCheck: false,
      disableOriginCheck: false,
      ipAddress: { ipAddressHeaders: [] },
    },
    disabledPaths: [
      "/sign-up/email",
      ...(!recovery ? ["/request-password-reset", "/reset-password"] : []),
      "/change-password",
      "/change-email",
      "/delete-user",
      "/sign-in/social",
      "/link-social",
      "/update-user",
      "/update-session",
      "/verify-email",
      "/send-verification-email",
    ],
    logger: { disabled: true },
    // Better Call imprime por defecto errores no controlados aun con logger.disabled.
    // Los propagamos al límite HTTP propio, que conserva códigos y redacta diagnósticos.
    onAPIError: { throw: true },
    telemetry: { enabled: false },
  };
}
