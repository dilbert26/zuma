import type { z } from "zod";
import type { adminAuditSchema, administratorBindingSchema } from "../schemas/auth.ts";

export type AdministratorBinding = z.infer<typeof administratorBindingSchema>;
export type AdminAuditChange = z.infer<typeof adminAuditSchema>;

export type ProductionRuntimeUsernameClassification =
  "expected_zuma_app" | "default_postgres" | "other";

export type ProductionRuntimeUsernameDiagnostic = Readonly<{
  classification: ProductionRuntimeUsernameClassification;
}>;

/** Solo procede del autorizador de servidor; nunca deserializarlo desde un formulario. */
export interface AdministratorPrincipal {
  readonly administratorId: string;
  readonly sessionId: string;
  readonly authenticatedAt: Date;
}

export interface AdministrationAccess {
  /** Lector de sesión verificada por Better Auth; no un objeto enviado por el cliente. */
  readSession(): Promise<unknown>;
  readBinding(userId: string): Promise<unknown>;
  now?: () => Date;
}
