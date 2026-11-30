import "server-only";
import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { betterAuth } from "better-auth";
import { buildAdministrativeAuthOptions } from "./auth.ts";
import { loadMailConfiguration } from "../config/mail.ts";
import { ResendTransport } from "../services/notifications/transport.ts";
import { OrderNotifications } from "../services/notifications/orders.ts";
import { NotificationRepository } from "../repositories/notifications.ts";
import { SecurityEvents } from "../repositories/security-events.ts";
import { withClient } from "../repositories/database.ts";
import { readAdministratorBinding } from "../repositories/administration.ts";
import { demoCheckoutEnabled } from "../config/demo-checkout.ts";

type Runtime = { pool: Pool; origin: string; auth: ReturnType<typeof betterAuth> };
export interface CommunicationCapabilities {
  securityEvents: SecurityEvents | null;
  notifications: OrderNotifications | null;
  recoveryEnabled: boolean;
  mailUnavailable: boolean;
}
const cached = new WeakMap<
  Pool,
  { fingerprint: string; auth: ReturnType<typeof betterAuth>; notifications: OrderNotifications }
>();
export async function withCommunications<T extends Runtime>(
  runtime: T,
  signingKey: string,
  development: boolean,
  enabled: boolean,
): Promise<T & CommunicationCapabilities> {
  const securityEvents = enabled ? new SecurityEvents(runtime.pool, signingKey) : null;
  const inactive = {
    ...runtime,
    securityEvents,
    notifications: null as OrderNotifications | null,
    recoveryEnabled: false,
    mailUnavailable: false,
  };
  if (!enabled || demoCheckoutEnabled()) {
    return inactive;
  }
  let mail;
  try {
    mail = await loadMailConfiguration();
  } catch {
    return { ...inactive, mailUnavailable: true };
  }
  if (!mail) {
    return inactive;
  }
  const fingerprint = createHash("sha256")
    .update(JSON.stringify({ mail, origin: runtime.origin, signingKey }))
    .digest("hex");
  let active = cached.get(runtime.pool);
  if (!active || active.fingerprint !== fingerprint) {
    const transport = new ResendTransport(mail);
    const auth = betterAuth(
      buildAdministrativeAuthOptions(
        { origin: runtime.origin, signingKey },
        runtime.pool,
        development,
        {
          sendResetPassword: async ({ user, token }) => {
            const binding = await withClient(runtime.pool, (c) =>
              readAdministratorBinding(c, user.id),
            );
            if (!binding?.enabled) {
              throw new Error("Recuperación no disponible");
            }
            const url = new URL("/admin/recuperar", runtime.origin);
            url.hash = new URLSearchParams({ token }).toString();
            await transport.send(
              {
                from: mail.from,
                to: [user.email],
                subject: "Zuma · Recuperar acceso administrativo",
                text: [
                  "Recibimos una solicitud para restablecer tu acceso a Zuma.",
                  "Este enlace es privado, de un solo uso y vence en 15 minutos:",
                  url.href,
                  "Si no lo solicitaste, ignora este mensaje. No compartas el enlace ni tu contraseña.",
                ].join("\n"),
              },
              "zuma-reset/" + createHash("sha256").update(token).digest("hex"),
            );
          },
          onPasswordReset: async ({ user }) => {
            const result = await withClient(runtime.pool, (c) =>
              c.query<{ revoked: boolean }>(
                "SELECT NOT EXISTS(SELECT 1 FROM zuma.admin_auth_session WHERE user_id=$1) AS revoked",
                [user.id],
              ),
            );
            if (result.rows[0]?.revoked !== true) {
              throw new Error("Revocación posterior no verificable");
            }
          },
        },
      ),
    );
    active = {
      fingerprint,
      auth,
      notifications: new OrderNotifications(
        new NotificationRepository(runtime.pool),
        transport,
        mail.from,
        runtime.origin,
      ),
    };
    cached.set(runtime.pool, active);
  }
  return {
    ...runtime,
    auth: active.auth,
    securityEvents,
    notifications: active.notifications,
    recoveryEnabled: true,
    mailUnavailable: false,
  };
}
