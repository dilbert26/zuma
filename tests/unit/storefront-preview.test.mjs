import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  demoProducts,
  demoPrice,
  findDemoProduct,
  resolveDemoSelection,
} from "../../src/config/demo-catalog.ts";
import { parseCents } from "../../src/services/pricing/money.ts";

test("las muestras tienen identidades únicas, presentaciones y precios válidos sin costos", () => {
  assert.equal(demoProducts.length, 4);
  assert.equal(new Set(demoProducts.map((item) => item.slug)).size, demoProducts.length);
  assert.equal(new Set(demoProducts.map((item) => item.category)).size, 4);
  for (const product of demoProducts) {
    assert.ok(product.variants.length > 0);
    assert.equal(new Set(product.variants.map((item) => item.id)).size, product.variants.length);
    assert.ok(product.image.startsWith("/demo/") && product.image.endsWith(".svg"));
    for (const variant of product.variants) {
      assert.ok(parseCents(variant.priceCents) > BigInt(0));
    }
    if (product.previousPriceCents) {
      assert.ok(
        parseCents(product.previousPriceCents) > parseCents(product.variants[0].priceCents),
      );
    }
  }
  assert.ok(!/acquisitionCost|DATABASE_URL|password/.test(JSON.stringify(demoProducts)));
});

test("la selección de muestra solo resuelve un producto y su propia presentación", () => {
  const product = demoProducts[0];
  assert.equal(findDemoProduct(product.slug), product);
  assert.equal(
    resolveDemoSelection(product.slug, product.variants[0].id).variant,
    product.variants[0],
  );
  assert.equal(resolveDemoSelection(product.slug, "variante-inexistente"), null);
  assert.equal(resolveDemoSelection("producto-inexistente", product.variants[0].id), null);
});

test("parámetros ambiguos o manipulados no se convierten en productos ni se reflejan", () => {
  for (const value of [
    undefined,
    null,
    [],
    ["rosa-de-seda"],
    {},
    "__proto__",
    "constructor",
    "<script>synthetic</script>",
  ]) {
    assert.equal(resolveDemoSelection(value, "30-ml"), null);
    assert.equal(resolveDemoSelection("rosa-de-seda", value), null);
  }
});

test("los precios de demostración se presentan como bolivianos sin floats", () => {
  assert.equal(demoPrice("12900"), "Bs 129,00");
  assert.equal(demoPrice("1999"), "Bs 19,99");
  assert.throws(() => demoPrice("19.99"));
});

test("las ilustraciones locales son SVG originales sin scripts ni recursos remotos", async () => {
  const assets = new Set(["/demo/ritual.svg", ...demoProducts.map((item) => item.image)]);
  for (const asset of assets) {
    const source = await readFile(new URL("../../public" + asset, import.meta.url), "utf8");
    assert.ok(source.startsWith("<svg"));
    assert.ok(!/<script|<foreignObject|\son\w+=|(?:href|src)=["']https?:/i.test(source));
    assert.ok(Buffer.byteLength(source) < 20000);
  }
});

test("la copia principal conserva los caracteres españoles en UTF-8", async () => {
  const source = await readFile(new URL("../../src/app/page.tsx", import.meta.url), "utf8");
  assert.ok(
    source.includes("colección") && source.includes("quién") && source.includes("pequeños"),
  );
  assert.ok(!source.includes("\uFFFD"));
});
