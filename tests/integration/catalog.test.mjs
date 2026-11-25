import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { CatalogRepository } from "../../src/repositories/catalog.ts";
import { RepositoryError, withTransaction } from "../../src/repositories/database.ts";
import { integrationSkip, startPostgresFixture } from "./remote-fixture.mjs";

let fixture,
  repo,
  sequence = 0;
const image = { url: "https://images.example.invalid/fixture.webp", alt: "Imagen sintética" };
const integration = (name, work) => test(name, { skip: integrationSkip }, work);
const code = (expected) => (error) => error instanceof RepositoryError && error.code === expected;
const pgCode = (expected) => (error) => error?.code === expected;
const created = { brands: [], categories: [], products: [], product_variants: [] };
const runId = randomUUID();
before(async () => {
  if (!integrationSkip) {
    fixture = await startPostgresFixture();
    repo = new CatalogRepository(fixture.pool);
    for (const [owner, method, table] of [
      [repo.brands, "create", "brands"],
      [repo.categories, "create", "categories"],
      [repo, "createProduct", "products"],
      [repo, "createVariant", "product_variants"],
    ]) {
      const original = owner[method].bind(owner);
      owner[method] = async (...args) => {
        const record = await original(...args);
        created[table].push(record.id);
        return record;
      };
    }
  }
});
after(async () => {
  if (fixture) {
    await fixture.cleanup(created);
    assert.equal(fixture.cleaned, true);
    console.log(JSON.stringify({ phase: "integration_cleanup", ...fixture.audit }));
  }
});

async function seed(twoVariants = false) {
  const number = ++sequence;
  const brand = await repo.brands.create({
    name: `Marca sintética ${number}`,
    slug: `marca-${runId}-${number}`,
  });
  const category = await repo.categories.create({
    name: `Categoría sintética ${number}`,
    slug: `categoria-${runId}-${number}`,
  });
  const input = {
    name: `Producto sintético ${number}`,
    slug: `producto-${runId}-${number}`,
    brandId: brand.id,
    categoryId: category.id,
    primaryImage: image,
  };
  const product = await repo.createProduct(input);
  const variantInput = {
    sku: `SYN-${runId}-${number}-1`,
    label: "50 ml",
    acquisitionCostCents: "4321",
    regularPriceCents: "12990",
    availabilityMode: "stock",
    isActive: true,
  };
  const variant = await repo.createVariant(product.id, variantInput);
  const second = twoVariants
    ? await repo.createVariant(product.id, {
        ...variantInput,
        sku: `SYN-${runId}-${number}-2`,
        label: "100 ml",
      })
    : null;
  return { brand, category, product, variant, second, input, variantInput };
}

integration("PostgreSQL: migración crea tablas, claves y relaciones", async () => {
  const result = await fixture.admin.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema=$1 ORDER BY table_name",
    ["zuma"],
  );
  assert.deepEqual(
    result.rows.map((r) => r.table_name),
    fixture.contract.tables,
  );
  const keys = await fixture.admin.query(
    `SELECT contype,count(*)::integer AS count FROM pg_constraint
     WHERE connamespace='zuma'::regnamespace
     AND conrelid IN (SELECT oid FROM pg_class WHERE relnamespace='zuma'::regnamespace
       AND relname IN ('brands','categories','products','product_variants')) GROUP BY contype`,
  );
  assert.equal(keys.rows.find((r) => r.contype === "p").count, 4);
  assert.equal(keys.rows.find((r) => r.contype === "f").count, 3);
});
integration("PostgreSQL: índices de relaciones y catálogo presentes", async () => {
  const result = await fixture.admin.query("SELECT indexname FROM pg_indexes WHERE schemaname=$1", [
    "zuma",
  ]);
  for (const name of [
    "products_category_status_idx",
    "products_brand_idx",
    "product_variants_product_idx",
  ]) {
    assert.ok(result.rows.some((r) => r.indexname === name));
  }
});
integration("PostgreSQL: migración repetida falla y conserva esquema", async () => {
  await assert.rejects(() => fixture.admin.query(fixture.migration), pgCode("42P06"));
  await fixture.admin.query("ROLLBACK");
  assert.equal(
    (
      await fixture.admin.query(
        "SELECT count(*)::integer AS count FROM information_schema.tables WHERE table_schema=$1",
        ["zuma"],
      )
    ).rows[0].count,
    fixture.contract.tables.length,
  );
});
integration("PostgreSQL: rol runtime sin DDL ni borrado físico", async () => {
  const role = await fixture.pool.query("SELECT current_user AS role");
  assert.equal(role.rows[0].role, "zuma_app");
  await assert.rejects(
    () => fixture.pool.query("CREATE TABLE zuma.forbidden (id integer)"),
    pgCode("42501"),
  );
  await assert.rejects(
    () => fixture.pool.query("DELETE FROM zuma.brands WHERE false"),
    pgCode("42501"),
  );
});
integration("PostgreSQL: marcas y categorías tienen CRUD y desactivación lógica", async () => {
  for (const repository of [repo.brands, repo.categories]) {
    const slug = `taxonomy-${randomUUID()}`;
    const record = await repository.create({ name: "Prueba", slug });
    assert.equal((await repository.get(record.id)).slug, slug);
    assert.equal(
      (await repository.update(record.id, { name: "Modificada", slug, isActive: true })).name,
      "Modificada",
    );
    assert.equal((await repository.setActive(record.id, false)).isActive, false);
    assert.ok((await repository.list(100)).some((r) => r.id === record.id));
  }
});
integration("PostgreSQL: producto y variante se crean, consultan y modifican", async () => {
  const s = await seed();
  await repo.updateVariant(s.variant.id, {
    ...s.variantInput,
    label: "60 ml",
    regularPriceCents: "14990",
  });
  await repo.updateProduct(s.product.id, { ...s.input, name: "Producto modificado" });
  const actual = await repo.getAdminProduct(s.product.id);
  assert.equal(actual.name, "Producto modificado");
  assert.equal(actual.variants[0].label, "60 ml");
  assert.equal(actual.variants[0].regularPriceCents, "14990");
  assert.equal(actual.variants[0].acquisitionCostCents, "4321");
});
integration("PostgreSQL: publicación y lectura pública excluyen costos", async () => {
  const s = await seed();
  assert.equal(await repo.getPublicProduct(s.product.id), null);
  await repo.updateProduct(s.product.id, { ...s.input, status: "published" });
  const actual = await repo.getPublicProduct(s.product.id);
  assert.ok(actual);
  assert.equal(actual.variants[0].regularPriceCents, "12990");
  assert.ok(
    !JSON.stringify(actual).includes("4321") && !JSON.stringify(actual).includes("acquisition"),
  );
  assert.ok((await repo.listPublicProducts()).some((p) => p.id === s.product.id));
});
integration("PostgreSQL: desactivar categoría o marca oculta sin borrar producto", async () => {
  const s = await seed();
  await repo.updateProduct(s.product.id, { ...s.input, status: "published" });
  await repo.brands.setActive(s.brand.id, false);
  assert.equal(await repo.getPublicProduct(s.product.id), null);
  await repo.brands.setActive(s.brand.id, true);
  assert.ok(await repo.getPublicProduct(s.product.id));
  await repo.categories.setActive(s.category.id, false);
  assert.equal(await repo.getPublicProduct(s.product.id), null);
  assert.equal((await repo.getAdminProduct(s.product.id)).status, "published");
});
integration("PostgreSQL: desactivar producto conserva datos administrativos", async () => {
  const s = await seed();
  await repo.deactivateProduct(s.product.id);
  assert.equal((await repo.getAdminProduct(s.product.id)).status, "disabled");
  assert.equal(await repo.getPublicProduct(s.product.id), null);
});
integration("PostgreSQL: publicación sin variantes activas hace rollback", async () => {
  const s = await seed();
  await repo.deactivateVariant(s.variant.id);
  await assert.rejects(
    () => repo.updateProduct(s.product.id, { ...s.input, status: "published" }),
    code("publication_invalid"),
  );
  assert.equal((await repo.getAdminProduct(s.product.id)).status, "draft");
});
integration("PostgreSQL: no desactiva la última variante publicada", async () => {
  const s = await seed();
  await repo.updateProduct(s.product.id, { ...s.input, status: "published" });
  await assert.rejects(() => repo.deactivateVariant(s.variant.id), code("publication_invalid"));
  assert.equal((await repo.getAdminProduct(s.product.id)).variants[0].isActive, true);
});
integration(
  "PostgreSQL: modificaciones concurrentes no eliminan ambas variantes activas",
  async () => {
    const s = await seed(true);
    await repo.updateProduct(s.product.id, { ...s.input, status: "published" });
    const results = await Promise.allSettled([
      repo.deactivateVariant(s.variant.id),
      repo.deactivateVariant(s.second.id),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(
      results.filter((r) => r.status === "rejected" && code("publication_invalid")(r.reason))
        .length,
      1,
    );
    assert.equal((await repo.getPublicProduct(s.product.id)).variants.length, 1);
  },
);
integration("PostgreSQL: claves únicas rechazan SKU y slug duplicados", async () => {
  const s = await seed();
  await assert.rejects(() => repo.createVariant(s.product.id, s.variantInput), code("conflict"));
  await assert.rejects(
    () => repo.brands.create({ name: "Otra", slug: s.brand.slug }),
    code("conflict"),
  );
});
integration(
  "PostgreSQL: FK rechaza referencias inexistentes y borrado de padres usados",
  async () => {
    const s = await seed();
    await assert.rejects(
      () =>
        repo.createProduct({ ...s.input, slug: `other-${randomUUID()}`, categoryId: randomUUID() }),
      code("invalid_reference"),
    );
    await assert.rejects(
      () => fixture.admin.query("DELETE FROM zuma.categories WHERE id=$1", [s.category.id]),
      pgCode("23503"),
    );
  },
);
integration(
  "PostgreSQL: CHECK monetario y foto resisten escrituras directas inválidas",
  async () => {
    const s = await seed();
    for (const sql of [
      "UPDATE zuma.product_variants SET acquisition_cost_cents=-1 WHERE id=$1",
      "UPDATE zuma.product_variants SET regular_price_cents=0 WHERE id=$1",
      "UPDATE zuma.product_variants SET regular_price_cents=1000000000000 WHERE id=$1",
    ]) {
      await assert.rejects(() => fixture.pool.query(sql, [s.variant.id]), pgCode("23514"));
    }
    await assert.rejects(
      () =>
        fixture.pool.query(
          "UPDATE zuma.products SET status='published',primary_image_url=NULL,primary_image_alt=NULL WHERE id=$1",
          [s.product.id],
        ),
      pgCode("23514"),
    );
  },
);
integration("PostgreSQL: callback fallido revierte todo y reutiliza conexión sana", async () => {
  const id = randomUUID(),
    slug = `rollback-${id}`;
  await assert.rejects(
    () =>
      withTransaction(fixture.pool, async (client) => {
        await client.query("INSERT INTO zuma.brands(id,name,slug) VALUES($1,$2,$3)", [
          id,
          "Solo sintético",
          slug,
        ]);
        throw new RepositoryError("conflict");
      }),
    code("conflict"),
  );
  assert.equal(await repo.brands.get(id), null);
  assert.equal((await fixture.pool.query("SELECT 1 AS value")).rows[0].value, 1);
});
integration("PostgreSQL: identificadores ausentes producen null o error controlado", async () => {
  const id = randomUUID();
  assert.equal(await repo.getAdminProduct(id), null);
  assert.equal(await repo.getPublicProduct(id), null);
  await assert.rejects(() => repo.deactivateProduct(id), code("not_found"));
});
