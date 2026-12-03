export const ADMINISTRATION_RUNTIME_FAILURE_CODES = [
  "production_config_validation",
  "better_auth_package_check",
  "runtime_pool_initialization",
  "better_auth_initialization",
  "catalog_repository_initialization",
  "postgres_connection_acquire",
  "postgres_identity_query",
  "postgres_tls_or_contract_validation",
  "postgres_role_policy_validation",
  "communications_initialization",
  "runtime_initialization_unknown",
  "production_environment_invalid",
  "production_tls_policy_invalid",
  "production_project_reference_invalid",
  "production_origin_invalid",
  "production_auth_secret_invalid",
  "production_runtime_url_syntax_invalid",
  "production_database_host_invalid",
  "production_database_runtime_role_invalid",
  "production_connection_policy_invalid",
  "production_database_password_invalid",
  "production_database_ca_invalid",
  "production_schema_marker_invalid",
  "production_configuration_unknown",
] as const;

export type AdministrationRuntimeFailureCode =
  (typeof ADMINISTRATION_RUNTIME_FAILURE_CODES)[number];

export class AdministrationRuntimeDiagnosticError extends Error {
  readonly code: AdministrationRuntimeFailureCode;

  constructor(code: AdministrationRuntimeFailureCode) {
    super("La inicialización de la administración no está disponible");
    this.name = "AdministrationRuntimeDiagnosticError";
    this.code = code;
  }
}

export async function atAdministrationRuntimeStage<T>(
  code: AdministrationRuntimeFailureCode,
  operation: () => T | Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof AdministrationRuntimeDiagnosticError) {
      throw error;
    }
    throw new AdministrationRuntimeDiagnosticError(code);
  }
}

export function administrationRuntimeFailureCode(error: unknown): AdministrationRuntimeFailureCode {
  if (
    error instanceof AdministrationRuntimeDiagnosticError &&
    ADMINISTRATION_RUNTIME_FAILURE_CODES.includes(error.code)
  ) {
    return error.code;
  }
  return "runtime_initialization_unknown";
}

/** Registra únicamente un código constante; nunca serializa el error original. */
export function logAdministrationRuntimeFailure(error: unknown): void {
  console.error("zuma_admin_runtime_failure", administrationRuntimeFailureCode(error));
}
