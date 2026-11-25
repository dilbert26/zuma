import test from "node:test";
import assert from "node:assert/strict";
import { CatalogRepository } from "../../src/repositories/catalog.ts";
import { RepositoryError, withClient, withTransaction } from "../../src/repositories/database.ts";
import { toPublicProduct } from "../../src/services/catalog/public-product.ts";

const productId = "10000000-0000-4000-8000-000000000001";
const categoryId = "20000000-0000-4000-8000-000000000001";
const variantId = "30000000-0000-4000-8000-000000000001";
const category = { id: categoryId, name: "Prueba", slug: "prueba", isActive: true };
const image = { url: "https://images.example.invalid/test.webp", alt: "Imagen sintética" };
const product = {
  id: productId,
  brandId: null,
  categoryId,
  name: "Producto",
  slug: "producto",
  description: "",
  status: "draft",
  isFeatured: false,
  primaryImage: null,
};
const variant = {
  id: variantId,
  productId,
  sku: "SYN-1",
  label: "50 ml",
  acquisitionCostCents: "4321",
  regularPriceCents: "12990",
  availabilityMode: "stock",
  isActive: true,
};
const inputProduct = () => ({ name: product.name, slug: product.slug, categoryId });
const inputVariant = () => ({
  sku: variant.sku,
  label: variant.label,
  acquisitionCostCents: "4321",
  regularPriceCents: "12990",
  availabilityMode: "stock",
  isActive: true,
});
const rows = (...values) => ({
  rows: values,
  rowCount: values.length,
  command: "SELECT",
  fields: [],
});

// Ejecutor inyectado: no interpreta SQL ni demuestra restricciones de PostgreSQL.
function fake(handler = () => rows()) {
  const calls = [],
    releases = [];
  let connects = 0;
  const client = {
    async query(text, values) {
      calls.push({ text, values });
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(text)) {
        return { ...rows(), command: text };
      }
      if (text.startsWith("SET LOCAL")) {
        return { ...rows(), command: "SET" };
      }
      return handler(text, values, calls);
    },
    release(discard) {
      releases.push(discard);
    },
  };
  const pool = {
    async connect() {
      connects++;
      return client;
    },
  };
  return {
    pool,
    client,
    calls,
    releases,
    get connects() {
      return connects;
    },
  };
}
const rejectsCode = (code) => (error) => error instanceof RepositoryError && error.code === code;

test("repositorio: validar entradas no abre conexiones", async () => {
  const f = fake(),
    repo = new CatalogRepository(f.pool);
  for (const operation of [
    () => repo.brands.create({ name: "", slug: "" }),
    () => repo.categories.get("invalid"),
    () => repo.createProduct({ ...inputProduct(), status: "published" }),
    () => repo.createVariant(productId, { ...inputVariant(), regularPriceCents: "0" }),
    () => repo.listPublicProducts(1000),
    () => repo.brands.setActive(categoryId, "false"),
  ]) {
    await assert.rejects(operation);
  }
  assert.equal(f.connects, 0);
});

for (const kind of ["brands", "categories"]) {
  test(`repositorio ${kind}: datos externos son parámetros, no SQL`, async () => {
    const name = "Prueba'); DROP TABLE zuma.products; --";
    const f = fake((sql, values) =>
      rows({ id: values[0], name: values[1], slug: values[2], isActive: values[3] }),
    );
    const result = await new CatalogRepository(f.pool)[kind].create({ name, slug: "safe-slug" });
    assert.equal(result.name, name);
    assert.ok(f.calls[0].text.includes("VALUES ($1,$2,$3,$4)"));
    assert.ok(!f.calls[0].text.includes(name));
    assert.equal(f.calls[0].values[1], name);
    assert.equal(f.releases.length, 1);
  });
  test(`repositorio ${kind}: consulta, listado, modificación y desactivación lógica`, async () => {
    const f = fake(() => rows(category)),
      repo = new CatalogRepository(f.pool)[kind];
    assert.deepEqual(await repo.get(categoryId), category);
    assert.deepEqual(await repo.list(5), [category]);
    assert.deepEqual(
      await repo.update(categoryId, { name: "Prueba", slug: "prueba", isActive: true }),
      category,
    );
    await repo.setActive(categoryId, false);
    assert.deepEqual(f.calls.at(-1).values, [categoryId, false]);
    assert.equal(
      f.calls.some((call) => /DELETE|TRUNCATE/.test(call.text)),
      false,
    );
    assert.equal(f.releases.length, 4);
    await assert.rejects(() => repo.update(categoryId, { name: "Prueba", slug: "prueba" }));
    assert.equal(f.connects, 4);
  });
}

test("repositorio: crear producto en borrador no inventa variantes ni existencias", async () => {
  const f = fake(() => rows(product));
  assert.deepEqual(await new CatalogRepository(f.pool).createProduct(inputProduct()), product);
  assert.equal(f.calls[0].values[6], "draft");
  assert.equal(f.calls[0].values.length, 10);
  assert.ok(!f.calls[0].text.includes("acquisition_cost"));
});

test("transacción: publicación bloquea producto, valida y confirma en un solo cliente", async () => {
  const published = { ...product, status: "published", primaryImage: image };
  const f = fake((sql) =>
    sql.includes("FOR UPDATE")
      ? rows(product)
      : sql.includes(" AS valid")
        ? rows({ valid: true })
        : rows(published),
  );
  const result = await new CatalogRepository(f.pool).updateProduct(productId, {
    ...inputProduct(),
    status: "published",
    primaryImage: image,
  });
  assert.equal(result.status, "published");
  assert.equal(f.calls[0].text, "BEGIN");
  assert.ok(
    f.calls.findIndex((call) => call.text.includes("FOR UPDATE")) <
      f.calls.findIndex((call) => call.text.startsWith("UPDATE")),
  );
  assert.equal(f.calls.at(-1).text, "COMMIT");
  assert.equal(f.connects, 1);
  assert.deepEqual(f.releases, [false]);
});

test("transacción: publicación inválida hace rollback y no actualiza", async () => {
  const f = fake((sql) => (sql.includes("FOR UPDATE") ? rows(product) : rows({ valid: false })));
  await assert.rejects(
    () =>
      new CatalogRepository(f.pool).updateProduct(productId, {
        ...inputProduct(),
        status: "published",
        primaryImage: image,
      }),
    rejectsCode("publication_invalid"),
  );
  assert.equal(f.calls.at(-1).text, "ROLLBACK");
  assert.equal(
    f.calls.some((call) => call.text.startsWith("UPDATE")),
    false,
  );
});

test("repositorio: crear variante bloquea el producto y conserva centavos como cadenas", async () => {
  const f = fake((sql) =>
    sql.includes("FOR UPDATE")
      ? rows(product)
      : sql.includes("count(*)")
        ? rows({ count: 0 })
        : rows(variant),
  );
  const result = await new CatalogRepository(f.pool).createVariant(productId, inputVariant());
  assert.equal(result.acquisitionCostCents, "4321");
  const insert = f.calls.find((call) => call.text.includes("INSERT"));
  assert.deepEqual(insert.values.slice(4, 6), ["4321", "12990"]);
  assert.ok(insert.text.includes("::text"));
  assert.equal(f.calls.at(-1).text, "COMMIT");
});

test("repositorio: respeta el máximo de variantes bajo el bloqueo del padre", async () => {
  const f = fake((sql) => (sql.includes("FOR UPDATE") ? rows(product) : rows({ count: 1000 })));
  await assert.rejects(
    () => new CatalogRepository(f.pool).createVariant(productId, inputVariant()),
    rejectsCode("variant_limit"),
  );
  assert.equal(
    f.calls.some((call) => call.text.includes("INSERT")),
    false,
  );
  assert.equal(f.calls.at(-1).text, "ROLLBACK");
});

test("repositorio: no desactiva la última variante de un producto publicado", async () => {
  const f = fake((sql) =>
    sql.includes("FOR UPDATE")
      ? rows({ ...product, status: "published", primaryImage: image })
      : sql.includes(" AS valid")
        ? rows({ valid: false })
        : rows({ productId }),
  );
  await assert.rejects(
    () => new CatalogRepository(f.pool).deactivateVariant(variantId),
    rejectsCode("publication_invalid"),
  );
  assert.equal(
    f.calls.some((call) => call.text.startsWith("UPDATE")),
    false,
  );
  assert.equal(f.calls.at(-1).text, "ROLLBACK");
});

test("repositorio: actualiza variante sin cambiarla de producto", async () => {
  const f = fake((sql) =>
    sql.includes("FOR UPDATE")
      ? rows(product)
      : sql.startsWith("UPDATE")
        ? rows({ ...variant, label: "100 ml" })
        : rows({ productId }),
  );
  const result = await new CatalogRepository(f.pool).updateVariant(variantId, {
    ...inputVariant(),
    label: "100 ml",
  });
  assert.equal(result.label, "100 ml");
  const update = f.calls.find((call) => call.text.startsWith("UPDATE"));
  assert.equal(update.values[0], variantId);
  assert.ok(!update.text.includes("SET product_id"));
});

test("repositorio: desactiva productos y variantes sin borrado físico", async () => {
  const f = fake((sql) =>
    sql.includes("FOR UPDATE")
      ? rows(product)
      : sql.startsWith("SELECT product_id")
        ? rows({ productId })
        : sql.includes("product_variants")
          ? rows({ ...variant, isActive: false })
          : rows({ ...product, status: "disabled" }),
  );
  const repo = new CatalogRepository(f.pool);
  assert.equal((await repo.deactivateProduct(productId)).status, "disabled");
  assert.equal((await repo.deactivateVariant(variantId)).isActive, false);
  assert.equal(
    f.calls.some((call) => /DELETE|TRUNCATE/.test(call.text)),
    false,
  );
});

test("consulta pública: no selecciona costo y exige contrato estricto", async () => {
  const publicProduct = toPublicProduct({
    ...product,
    status: "published",
    primaryImage: image,
    brand: null,
    category,
    variants: [variant],
  });
  const f = fake(() => rows({ product: publicProduct })),
    repo = new CatalogRepository(f.pool);
  assert.deepEqual(await repo.getPublicProduct(productId), publicProduct);
  assert.deepEqual(await repo.listPublicProducts(5), [publicProduct]);
  for (const call of f.calls) {
    assert.ok(!/acquisition|cost_cents/i.test(call.text));
    assert.ok(call.text.includes("c.is_active") && call.text.includes("p.status='published'"));
  }
  const injected = fake(() =>
    rows({ product: { ...publicProduct, acquisitionCostCents: "4321" } }),
  );
  await assert.rejects(
    () => new CatalogRepository(injected.pool).getPublicProduct(productId),
    rejectsCode("storage_error"),
  );
});

test("consulta administrativa: valida agregado privado; consulta ausente devuelve null", async () => {
  const aggregate = { ...product, brand: null, category, variants: [variant] };
  const f = fake(() => rows(aggregate));
  assert.equal(
    (await new CatalogRepository(f.pool).getAdminProduct(productId)).variants[0]
      .acquisitionCostCents,
    "4321",
  );
  const empty = new CatalogRepository(fake().pool);
  assert.equal(await empty.getAdminProduct(productId), null);
  assert.equal(await empty.getPublicProduct(productId), null);
  assert.equal(await empty.brands.get(categoryId), null);
  await assert.rejects(
    () => empty.categories.setActive(categoryId, false),
    rejectsCode("not_found"),
  );
});

for (const [pgCode, expected] of [
  ["23505", "conflict"],
  ["23503", "invalid_reference"],
  ["23514", "constraint_violation"],
  ["08006", "storage_error"],
]) {
  test(`errores: SQLSTATE ${pgCode} se traduce sin datos privados`, async () => {
    const f = fake(() => {
      throw Object.assign(new Error("Detalle privado sintético: costo 4321"), { code: pgCode });
    });
    try {
      await new CatalogRepository(f.pool).brands.get(categoryId);
      assert.fail("No debía completar");
    } catch (error) {
      assert.ok(rejectsCode(expected)(error));
      assert.ok(!JSON.stringify(error).includes("4321"));
      assert.ok(!error.message.includes("Detalle"));
    }
    assert.equal(f.releases.length, 1);
  });
}

test("transacción: callback fallido revierte, libera y nunca confirma", async () => {
  const f = fake();
  await assert.rejects(
    () =>
      withTransaction(f.pool, async () => {
        throw new RepositoryError("conflict");
      }),
    rejectsCode("conflict"),
  );
  assert.equal(f.calls.at(-1).text, "ROLLBACK");
  assert.ok(!f.calls.some((call) => call.text === "COMMIT"));
  assert.deepEqual(f.releases, [false]);
});

test("transacción: rollback fallido destruye la conexión una sola vez", async () => {
  const f = fake();
  const original = f.client.query;
  f.client.query = async (sql, ...rest) => {
    if (sql === "ROLLBACK") {
      throw Error("ficticio");
    }
    return original(sql, ...rest);
  };
  await assert.rejects(
    () =>
      withTransaction(f.pool, async () => {
        throw Error("ficticio");
      }),
    rejectsCode("transaction_failed"),
  );
  assert.deepEqual(f.releases, [true]);
});

test("transacción: COMMIT que responde ROLLBACK no se interpreta como éxito", async () => {
  const f = fake();
  const original = f.client.query;
  f.client.query = async (sql, ...rest) =>
    sql === "COMMIT" ? { ...rows(), command: "ROLLBACK" } : original(sql, ...rest);
  await assert.rejects(
    () => withTransaction(f.pool, async () => 123),
    rejectsCode("transaction_failed"),
  );
  assert.deepEqual(f.releases, [true]);
});

test("conexión no disponible bloquea sin reenviar diagnósticos del controlador", async () => {
  await assert.rejects(
    () =>
      withClient(
        {
          async connect() {
            throw Error("private synthetic");
          },
        },
        async () => 123,
      ),
    rejectsCode("storage_error"),
  );
});

test("catálogo: NUL se rechaza antes de llegar a un campo text de PostgreSQL", async () => {
  const f = fake(),
    repo = new CatalogRepository(f.pool);
  await assert.rejects(() =>
    repo.createProduct({ ...inputProduct(), description: "texto\0inválido" }),
  );
  await assert.rejects(() =>
    repo.createProduct({ ...inputProduct(), primaryImage: { ...image, url: image.url + "\0" } }),
  );
  assert.equal(f.connects, 0);
});

test("catálogo: la proyección pura también oculta taxonomías inactivas", () => {
  const aggregate = {
    ...product,
    status: "published",
    primaryImage: image,
    brand: null,
    category,
    variants: [variant],
  };
  assert.equal(toPublicProduct({ ...aggregate, category: { ...category, isActive: false } }), null);
  assert.equal(
    toPublicProduct({ ...aggregate, brandId: categoryId, brand: { ...category, isActive: false } }),
    null,
  );
});

test("transacción: BEGIN fallido impide el trabajo y descarta el cliente", async () => {
  const f = fake();
  let ran = false;
  const original = f.client.query;
  f.client.query = async (sql, ...rest) => {
    if (sql === "BEGIN") {
      throw Error("Diagnóstico sintético de conexión");
    }
    return original(sql, ...rest);
  };
  await assert.rejects(
    () => withTransaction(f.pool, async () => (ran = true)),
    rejectsCode("storage_error"),
  );
  assert.equal(ran, false);
  assert.ok(!f.calls.some((call) => call.text === "ROLLBACK" || call.text === "COMMIT"));
  assert.deepEqual(f.releases, [true]);
});

test("transacción: fallo al fijar límites revierte antes del trabajo", async () => {
  const f = fake();
  let ran = false;
  const original = f.client.query;
  f.client.query = async (sql, ...rest) => {
    if (sql.startsWith("SET LOCAL")) {
      throw Error("Límite sintético no disponible");
    }
    return original(sql, ...rest);
  };
  await assert.rejects(
    () => withTransaction(f.pool, async () => (ran = true)),
    rejectsCode("storage_error"),
  );
  assert.equal(ran, false);
  assert.deepEqual(
    f.calls.map((call) => call.text),
    ["BEGIN", "ROLLBACK"],
  );
  assert.deepEqual(f.releases, [false]);
});

test("transacción: respuesta perdida de COMMIT no da éxito ni reintenta", async () => {
  const f = fake();
  let executions = 0,
    commits = 0;
  const original = f.client.query;
  f.client.query = async (sql, ...rest) => {
    if (sql === "COMMIT") {
      commits++;
      throw Object.assign(new Error("Respuesta sintética perdida"), { code: "08006" });
    }
    return original(sql, ...rest);
  };
  await assert.rejects(
    () => withTransaction(f.pool, async () => ++executions),
    rejectsCode("storage_error"),
  );
  assert.equal(executions, 1);
  assert.equal(commits, 1);
  assert.equal(f.calls.at(-1).text, "ROLLBACK");
  assert.deepEqual(f.releases, [true]);
});

test("transacción: error desconocido del trabajo no publica detalles internos", async () => {
  const f = fake();
  await assert.rejects(
    () =>
      withTransaction(f.pool, async () => {
        throw new Error("Detalle interno sintético que debe permanecer privado");
      }),
    (error) => {
      assert.ok(rejectsCode("storage_error")(error));
      assert.ok(!error.message.includes("Detalle interno"));
      assert.equal(error.cause, undefined);
      return true;
    },
  );
  assert.equal(f.calls.at(-1).text, "ROLLBACK");
  assert.deepEqual(f.releases, [false]);
});

test("consulta pública: rechaza costos privados inyectados dentro de variantes", async () => {
  const publicProduct = toPublicProduct({
    ...product,
    status: "published",
    primaryImage: image,
    brand: null,
    category,
    variants: [variant],
  });
  const injected = fake(() =>
    rows({
      product: {
        ...publicProduct,
        variants: publicProduct.variants.map((item) => ({ ...item, acquisitionCostCents: "4321" })),
      },
    }),
  );
  await assert.rejects(
    () => new CatalogRepository(injected.pool).getPublicProduct(productId),
    rejectsCode("storage_error"),
  );
  assert.equal(injected.releases.length, 1);
});

test("consulta pública: el límite es un parámetro validado, no SQL externo", async () => {
  const f = fake(),
    repo = new CatalogRepository(f.pool);
  assert.deepEqual(await repo.listPublicProducts(7), []);
  assert.deepEqual(f.calls[0].values, [7]);
  assert.ok(f.calls[0].text.endsWith("LIMIT $1"));
  for (const limit of [0, -1, 1.5, "7", NaN]) {
    await assert.rejects(() => repo.listPublicProducts(limit));
  }
  assert.equal(f.connects, 1);
});
