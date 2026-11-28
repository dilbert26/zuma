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

// Contrato futuro: únicamente después de aplicar 0003 con autorización expresa.
export const DEVELOPMENT_PHOTO_SCHEMA_MARKER = JSON.stringify({
  ...JSON.parse(DEVELOPMENT_SCHEMA_MARKER),
  contractVersion: 3,
  migrations: {
    ...JSON.parse(DEVELOPMENT_SCHEMA_MARKER).migrations,
    "0003_product_photos.sql": "2393ccdce8056c221ef1b194ae30f9812d18d67369204c786fe4d1232d2facdc",
  },
});

// Preparado localmente. No habilitar mediante cambios de marcador sin aplicar y verificar 0004.
export const DEVELOPMENT_CREATION_SCHEMA_MARKER = JSON.stringify({
  ...JSON.parse(DEVELOPMENT_PHOTO_SCHEMA_MARKER),
  contractVersion: 4,
  migrations: {
    ...JSON.parse(DEVELOPMENT_PHOTO_SCHEMA_MARKER).migrations,
    "0004_product_creation_operations.sql":
      "a4f9b710584f3c885eb0638ccc8528843eb7e963b791ac93345a9bb03fda05a9",
  },
});

export const DEVELOPMENT_COMMERCE_SCHEMA_MARKER = JSON.stringify({
  ...JSON.parse(DEVELOPMENT_CREATION_SCHEMA_MARKER),
  contractVersion: 5,
  migrations: {
    ...JSON.parse(DEVELOPMENT_CREATION_SCHEMA_MARKER).migrations,
    "0005_commerce.sql": "2c790924af03f5e4fc2c0b6c74a30415dbc1e4cc57b0925ec3ee07432b8553a0",
  },
});

export const DEVELOPMENT_CONTROLS_SCHEMA_MARKER = JSON.stringify({
  ...JSON.parse(DEVELOPMENT_COMMERCE_SCHEMA_MARKER),
  contractVersion: 6,
  migrations: {
    ...JSON.parse(DEVELOPMENT_COMMERCE_SCHEMA_MARKER).migrations,
    "0006_commercial_controls.sql":
      "92364771ec0fd3ee4a799a23296a47fe5f038214190d5415325f0f73d3539c6c",
  },
});

export const DEVELOPMENT_COMMUNICATIONS_SCHEMA_MARKER = JSON.stringify({
  ...JSON.parse(DEVELOPMENT_CONTROLS_SCHEMA_MARKER),
  contractVersion: 7,
  migrations: {
    ...JSON.parse(DEVELOPMENT_CONTROLS_SCHEMA_MARKER).migrations,
    "0007_communications.sql": "c8c0bc50e1bfb37c015a6b7c696f94413e6ab61b54e363d2f2302558f1463a30",
  },
});
