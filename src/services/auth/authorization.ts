import "server-only";
import {
  ADMIN_FRESH_SECONDS,
  ADMIN_SESSION_SECONDS,
  administratorBindingSchema,
  authenticationSessionSchema,
} from "../../schemas/auth.ts";
import type { AdministrationAccess, AdministratorPrincipal } from "../../types/administration.ts";

export class AdministrationAccessError extends Error {
  readonly code:
    | "authentication_required"
    | "forbidden"
    | "authentication_unavailable"
    | "reauthentication_required";
  constructor(code: AdministrationAccessError["code"]) {
    super("No se puede autorizar la operación administrativa");
    this.name = "AdministrationAccessError";
    this.code = code;
  }
}

function accessTime(access: AdministrationAccess): Date {
  try {
    const now = (access.now ?? (() => new Date()))();
    if (!Number.isFinite(now.getTime())) {
      throw new Error();
    }
    return now;
  } catch {
    throw new AdministrationAccessError("authentication_unavailable");
  }
}

/** La fuente de sesión debe ser de servidor, validada y sin caché compartida. */
export async function requireAdministrator(
  access: AdministrationAccess,
): Promise<AdministratorPrincipal> {
  const now = accessTime(access);
  let session: ReturnType<typeof authenticationSessionSchema.safeParse>;
  let binding: ReturnType<typeof administratorBindingSchema.safeParse>;
  try {
    session = authenticationSessionSchema.safeParse(await access.readSession());
  } catch {
    throw new AdministrationAccessError("authentication_unavailable");
  }
  if (!session.success) {
    throw new AdministrationAccessError("authentication_required");
  }
  const { user, session: current } = session.data;
  if (
    current.userId !== user.id ||
    current.createdAt > now ||
    current.expiresAt <= now ||
    current.expiresAt <= current.createdAt ||
    now.getTime() - current.createdAt.getTime() >= ADMIN_SESSION_SECONDS * 1000
  ) {
    throw new AdministrationAccessError("authentication_required");
  }
  try {
    binding = administratorBindingSchema.safeParse(await access.readBinding(user.id));
  } catch {
    throw new AdministrationAccessError("authentication_unavailable");
  }
  if (!binding.success || !binding.data.enabled || binding.data.userId !== user.id) {
    throw new AdministrationAccessError("forbidden");
  }
  return Object.freeze({
    administratorId: user.id,
    sessionId: current.id,
    authenticatedAt: new Date(current.createdAt),
  });
}

export async function requireFreshAdministrator(
  access: AdministrationAccess,
): Promise<AdministratorPrincipal> {
  const now = accessTime(access);
  const principal = await requireAdministrator({ ...access, now: () => now });
  if (now.getTime() - principal.authenticatedAt.getTime() > ADMIN_FRESH_SECONDS * 1000) {
    throw new AdministrationAccessError("reauthentication_required");
  }
  return principal;
}
