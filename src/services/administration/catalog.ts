import "server-only";
import { z } from "zod";
import { CatalogRepository } from "../../repositories/catalog.ts";
import { withTransaction, RepositoryError, type CatalogPool } from "../../repositories/database.ts";
import {
  appendAdministratorAudit,
  lockAdministrativeAuthorization,
} from "../../repositories/administration.ts";
import { adminProductSaveSchema } from "../../schemas/admin-catalog.ts";
import {
  brandInputSchema,
  catalogIdSchema,
  type AdminCatalogProduct,
} from "../../schemas/catalog.ts";
import type { AdministrativeProductFormData } from "../../types/catalog-admin.ts";
import { requireAdministrator, requireFreshAdministrator } from "../auth/authorization.ts";
import type { AdministrationAccess } from "../../types/administration.ts";
import { isDevelopmentStorageReference } from "../../schemas/product-photos.ts";
import { assertNoPendingCreation } from "../../repositories/administration.ts";
import { assertImportedProductEditable } from "../../repositories/catalog-approval.ts";

/** Solo después de autorización. Nunca usar esta proyección privada en rutas públicas. */
export function administrativeProductForm(
  product: AdminCatalogProduct,
): AdministrativeProductFormData {
  return {
    id: product.id,
    name: product.name,
    slug: product.slug,
    description: product.description,
    brandId: product.brandId,
    categoryId: product.categoryId,
    status: product.status,
    isFeatured: product.isFeatured,
    primaryImage: product.primaryImage,
    variants: product.variants.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      label: variant.label,
      acquisitionCostCents: variant.acquisitionCostCents,
      regularPriceCents: variant.regularPriceCents,
      availabilityMode: variant.availabilityMode,
      isActive: variant.isActive,
    })),
  };
}

export async function saveAdministrativeProduct(
  pool: CatalogPool,
  access: AdministrationAccess,
  value: unknown,
  photosEnabled = false,
  creationEnabled = false,
) {
  const actor = await requireFreshAdministrator(access);
  const input = adminProductSaveSchema.parse(value);
  if (creationEnabled && !input.id) {
    throw new RepositoryError("creation_pending");
  }
  return withTransaction(pool, async (client) => {
    await lockAdministrativeAuthorization(client, actor);
    const repository = new CatalogRepository(pool, client);
    if (input.id) {
      // Serializa el agregado antes de leer sus variantes; no hay transacciones anidadas.
      await client.query("SELECT id FROM zuma.products WHERE id=$1 FOR UPDATE", [input.id]);
      if (creationEnabled) {
        await assertNoPendingCreation(client, input.id);
      }
      const existing = await repository.getAdminProduct(input.id);
      if (!existing) {
        throw new RepositoryError("not_found");
      }
      await assertImportedProductEditable(client, input.id);
      // La galería guarda las fotografías por separado. Conservar siempre la
      // principal actual, también HTTPS anterior o null tras una eliminación.
      // No restaurar ni sobrescribir imágenes con una copia antigua del navegador.
      input.product.primaryImage = existing.primaryImage;
      const existingIds = new Set(existing.variants.map((variant) => variant.id));
      const submittedIds = new Set(
        input.variants.flatMap((variant) => (variant.id ? [variant.id] : [])),
      );
      if (
        existingIds.size !== submittedIds.size ||
        [...submittedIds].some((id) => !existingIds.has(id))
      ) {
        throw new RepositoryError("invalid_reference");
      }
    }
    if (
      !input.id &&
      photosEnabled &&
      input.product.primaryImage &&
      isDevelopmentStorageReference(input.product.primaryImage.url)
    ) {
      throw new RepositoryError("invalid_reference");
    }
    const staged = { ...input.product, status: "draft" as const };
    const product = input.id
      ? await repository.updateProduct(input.id, staged)
      : await repository.createProduct(staged);
    for (const variant of input.variants) {
      const { id, ...fields } = variant;
      const saved = id
        ? await repository.updateVariant(id, fields)
        : await repository.createVariant(product.id, fields);
      await appendAdministratorAudit(client, actor.administratorId, {
        entity: "variant",
        entityId: saved.id,
        operation: id ? "update" : "create",
        changedFields: [
          "sku",
          "label",
          "acquisitionCostCents",
          "regularPriceCents",
          "availabilityMode",
          "isActive",
        ],
      });
    }
    const saved = await repository.updateProduct(product.id, input.product);
    await appendAdministratorAudit(client, actor.administratorId, {
      entity: "product",
      entityId: saved.id,
      operation: input.product.status === "published" ? "publish" : input.id ? "update" : "create",
      changedFields: [
        "name",
        "slug",
        "description",
        "brandId",
        "categoryId",
        "status",
        "isFeatured",
        "primaryImage",
      ],
    });
    return { id: saved.id };
  });
}

const taxonomySave = z.strictObject({
  kind: z.enum(["brands", "categories"]),
  id: catalogIdSchema.optional(),
  value: brandInputSchema,
});
export async function saveAdministrativeTaxonomy(
  pool: CatalogPool,
  access: AdministrationAccess,
  value: unknown,
) {
  const actor = await requireAdministrator(access);
  const input = taxonomySave.parse(value);
  return withTransaction(pool, async (client) => {
    await lockAdministrativeAuthorization(client, actor);
    const repository = new CatalogRepository(pool, client)[input.kind];
    const saved = input.id
      ? await repository.update(input.id, input.value)
      : await repository.create(input.value);
    await appendAdministratorAudit(client, actor.administratorId, {
      entity: input.kind === "brands" ? "brand" : "category",
      entityId: saved.id,
      operation: input.id ? "update" : "create",
      changedFields: ["name", "slug", "isActive"],
    });
    return { id: saved.id };
  });
}
