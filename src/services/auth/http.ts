import "server-only";
import { administratorLoginSchema, authenticationSessionSchema } from "../../schemas/auth.ts";
import { requireAdministrator, requireFreshAdministrator } from "./authorization.ts";
import type { AdministrationAccess } from "../../types/administration.ts";
import { recoveryRequestSchema, recoveryResetSchema } from "../../schemas/password-recovery.ts";
import type { SecurityEventKind } from "../../repositories/security-events.ts";

export class AdminHttpError extends Error {
  readonly status: number;
  constructor(status = 400) {
    super("Solicitud no permitida");
    this.status = status;
  }
}

export function safeJson(value: unknown, status = 200): Response {
  return Response.json(value, {
    status,
    headers: { "Cache-Control": "no-store, private", "X-Content-Type-Options": "nosniff" },
  });
}

export function assertSameOrigin(
  request: Request,
  origin: string,
  contentTypes: readonly string[] = ["application/json"],
): void {
  const expected = new URL(origin);
  const incoming = new URL(request.url);
  // NextRequest 16.4.6 normaliza la URL interna, no Origin ni Host. Solo se
  // admite esa representación para el host numérico configurado explícitamente.
  const normalizedLoopback =
    expected.hostname === "127.0.0.1" &&
    incoming.hostname === "localhost" &&
    incoming.protocol === expected.protocol &&
    incoming.port === expected.port;
  if (
    expected.origin !== origin ||
    incoming.username ||
    incoming.password ||
    (incoming.origin !== origin && !normalizedLoopback) ||
    request.headers.get("host") !== expected.host ||
    request.headers.get("origin") !== origin ||
    request.headers.get("sec-fetch-site") === "cross-site" ||
    !contentTypes.includes(request.headers.get("content-type")?.split(";")[0].trim() ?? "")
  ) {
    throw new AdminHttpError(403);
  }
}

/** Límite durante la lectura, incluso sin Content-Length. No se registran entradas. */
export async function readAdminJson(request: Request, limit = 65536): Promise<unknown> {
  const reader = request.body?.getReader();
  if (!reader) {
    throw new AdminHttpError();
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new AdminHttpError(408)), 15000);
  });
  try {
    while (true) {
      const part = await Promise.race([reader.read(), deadline]);
      if (part.done) {
        break;
      }
      size += part.value.byteLength;
      if (size > limit) {
        throw new AdminHttpError(413);
      }
      chunks.push(part.value);
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof AdminHttpError) {
      throw error;
    }
    throw new AdminHttpError();
  } finally {
    clearTimeout(timer);
    reader.releaseLock();
  }
}

export interface AuthHttpDependencies {
  origin: string;
  handler(request: Request): Promise<Response>;
  access(headers: Headers): AdministrationAccess;
  revoke(sessionId: string, userId: string, all: boolean): Promise<void>;
  sessionExists(sessionId: string, userId: string, all: boolean): Promise<boolean>;
  recoveryEnabled?: boolean;
  recordSecurity?(kind: SecurityEventKind, userId?: string, email?: string): Promise<void>;
}

function copyCookies(source: Response, target: Response) {
  for (const cookie of source.headers.getSetCookie()) {
    target.headers.append("Set-Cookie", cookie);
  }
  return target;
}

/** Lista cerrada: no se publica el router completo de Better Auth. */
export async function handleAdministrativeAuth(
  request: Request,
  operation: string,
  dependencies: AuthHttpDependencies,
): Promise<Response> {
  if (
    request.method !== "POST" ||
    ![
      "sign-in/email",
      "sign-out",
      "revoke-all",
      ...(dependencies.recoveryEnabled ? ["request-password-reset", "reset-password"] : []),
    ].includes(operation)
  ) {
    return safeJson({ error: "Ruta no disponible" }, 404);
  }
  try {
    assertSameOrigin(request, dependencies.origin);
    const body = await readAdminJson(request, 4096);
    if (operation === "request-password-reset" || operation === "reset-password") {
      const parsed = (
        operation === "request-password-reset" ? recoveryRequestSchema : recoveryResetSchema
      ).safeParse(body);
      if (!parsed.success) {
        return safeJson(
          { error: "Revisa el correo, el enlace y la contraseña (15 a 128 caracteres)" },
          400,
        );
      }
      const requested = operation === "request-password-reset";
      const acknowledgement = () =>
        safeJson({
          success: true,
          message: "Si el correo corresponde a la cuenta autorizada, recibirás un enlace privado",
        });
      let result: Response;
      try {
        result = await dependencies.handler(
          new Request(`${dependencies.origin}/api/auth/${operation}`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: dependencies.origin },
            body: JSON.stringify(parsed.data),
          }),
        );
      } catch (error) {
        // Un fallo del proveedor para una cuenta conocida tampoco revela su existencia.
        if (requested) {
          return acknowledgement();
        }
        throw error;
      }
      if (requested && result.status !== 429) {
        return acknowledgement();
      }
      if (!result.ok) {
        return safeJson(
          {
            error:
              result.status === 429
                ? "Demasiados intentos. Espera antes de volver a intentar"
                : "No se confirmó la recuperación. El enlace puede haber vencido o ya no ser válido",
          },
          result.status === 429 ? 429 : result.status >= 500 ? 503 : 400,
        );
      }
      return safeJson({
        success: true,
        message:
          operation === "request-password-reset"
            ? "Si el correo corresponde a la cuenta autorizada, recibirás un enlace privado"
            : "Contraseña actualizada; las sesiones anteriores se revocaron. Inicia sesión nuevamente",
      });
    }
    if (operation === "sign-in/email") {
      const parsed = administratorLoginSchema.safeParse(body);
      if (!parsed.success) {
        return safeJson({ error: "Revisa el correo y la contraseña" }, 400);
      }
      const result = await dependencies.handler(
        new Request(`${dependencies.origin}/api/auth/sign-in/email`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: dependencies.origin },
          body: JSON.stringify({ ...parsed.data, rememberMe: false }),
        }),
      );
      if (!result.ok) {
        if (result.status !== 429) {
          await dependencies.recordSecurity?.("login_failure", undefined, parsed.data.email);
        }
        return safeJson(
          {
            error:
              result.status === 429
                ? "Demasiados intentos. Espera un minuto"
                : "No se pudo iniciar sesión",
          },
          result.status === 429 ? 429 : result.status >= 500 ? 503 : 401,
        );
      }
      const cookies = result.headers
        .getSetCookie()
        .map((value) => value.split(";")[0])
        .join("; ");
      if (!cookies) {
        throw new AdminHttpError(503);
      }
      const headers = new Headers({ cookie: cookies });
      const candidate = authenticationSessionSchema.parse(
        await dependencies.access(headers).readSession(),
      );
      try {
        await requireAdministrator(dependencies.access(headers));
        await dependencies.recordSecurity?.(
          "login_success",
          candidate.session.userId,
          parsed.data.email,
        );
      } catch {
        await dependencies.revoke(candidate.session.id, candidate.user.id, false);
        if (await dependencies.sessionExists(candidate.session.id, candidate.user.id, false)) {
          throw new AdminHttpError(503);
        }
        await dependencies.recordSecurity?.("login_failure", undefined, parsed.data.email);
        throw new AdminHttpError(403);
      }
      // El token de la respuesta original nunca se envía como JSON al navegador.
      return copyCookies(result, safeJson({ success: true }));
    }
    if (!body || typeof body !== "object" || Object.keys(body).length) {
      throw new AdminHttpError();
    }
    const access = dependencies.access(request.headers);
    const all = operation === "revoke-all";
    const session = authenticationSessionSchema.safeParse(await access.readSession());
    if (session.success) {
      if (all) {
        await requireFreshAdministrator(access);
      }
      await dependencies.revoke(session.data.session.id, session.data.user.id, all);
      // Consulta independiente: un HTTP 200 del motor no demuestra revocación.
      if (await dependencies.sessionExists(session.data.session.id, session.data.user.id, all)) {
        throw new AdminHttpError(503);
      }
      if (await access.readSession()) {
        throw new AdminHttpError(503);
      }
    } else if (all) {
      throw new AdminHttpError(401);
    }
    const result = await dependencies.handler(
      new Request(`${dependencies.origin}/api/auth/sign-out`, {
        method: "POST",
        headers: request.headers,
        body: "{}",
      }),
    );
    if (!result.ok) {
      throw new AdminHttpError(503);
    }
    if (session.success) {
      await dependencies.recordSecurity?.(
        all ? "revocation" : "logout",
        session.data.session.userId,
      );
    }
    return copyCookies(result, safeJson({ success: true, revoked: true }));
  } catch (error) {
    return safeJson(
      { error: "No se pudo completar la operación de acceso" },
      error instanceof AdminHttpError ? error.status : 503,
    );
  }
}
