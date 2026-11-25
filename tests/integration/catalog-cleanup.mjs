import { DevelopmentTargetError } from "./remote-target.mjs";

const order = ["product_variants", "products", "brands", "categories"];

/** Solo los UUID registrados después de creaciones satisfactorias de esta ejecución. */
export async function removeCreatedCatalogRows(client, created) {
  if (
    !created ||
    Object.keys(created).sort().join(",") !== [...order].sort().join(",") ||
    order.some(
      (table) =>
        !Array.isArray(created[table]) ||
        created[table].length > 1000 ||
        new Set(created[table]).size !== created[table].length ||
        created[table].some((id) => !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)),
    )
  ) {
    throw new DevelopmentTargetError("cleanup_identifiers_invalid");
  }
  let removed = 0;
  for (const table of order) {
    if (created[table].length) {
      const result = await client.query(`DELETE FROM zuma.${table} WHERE id=ANY($1::uuid[])`, [
        created[table],
      ]);
      removed += result.rowCount;
    }
  }
  return removed;
}
