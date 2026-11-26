import { DEVELOPMENT_PROJECT_REF } from "./development-database.ts";

// Contrato revisado, independiente de credenciales y del mecanismo de aprovisionamiento.
export const DEVELOPMENT_SCHEMA_MARKER = JSON.stringify({
  purpose: "zuma-development",
  projectRef: DEVELOPMENT_PROJECT_REF,
  contractVersion: 2,
  migrations: {
    "0001_catalog.sql": "68e80acf4981335e2b9c062e8670c0afb5f2001a8958ef347895aaa7a8d32feb",
    "0002_administration_auth.sql":
      "dac45a51c8eeb37476468db8296623e728acc08f4f1b6b1db8515d13e274b2aa",
  },
});
