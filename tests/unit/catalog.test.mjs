import test from "node:test";
import assert from "node:assert/strict";
import {
  brandInputSchema,
  categoryInputSchema,
  productInputSchema,
  variantInputSchema,
  adminCatalogProductSchema,
  imageReferenceSchema,
} from "../../src/schemas/catalog.ts";
import { toPublicProduct } from "../../src/services/catalog/public-product.ts";

const productId = "10000000-0000-4000-8000-000000000001";
const categoryId = "20000000-0000-4000-8000-000000000001";
const brandId = "30000000-0000-4000-8000-000000000001";
const variantId = "40000000-0000-4000-8000-000000000001";

function fixture() {
  return {
    id: productId,
    name: "Perfume sintético de prueba",
    slug: "perfume-de-prueba",
    description: "Datos ficticios; ningún artículo comercial real.",
    brandId,
    categoryId,
    status: "published",
    isFeatured: true,
    primaryImage: { url: "https://images.example.invalid/product.webp", alt: "Frasco de prueba" },
    brand: { id: brandId, name: "Marca de prueba", slug: "marca-de-prueba" },
    category: { id: categoryId, name: "Perfumes", slug: "perfumes" },
    variants: [
      {
        id: variantId,
        productId,
        sku: "SYN-50",
        label: "50 ml",
        acquisitionCostCents: "4321",
        regularPriceCents: "12990",
        availabilityMode: "stock",
        isActive: true,
      },
    ],
  };
}

test("marcas y categorías normalizan el nombre y rechazan slugs inválidos o campos inesperados", () => {
  for (const schema of [brandInputSchema, categoryInputSchema]) {
    assert.equal(schema.parse({ name: "  Perfumes  ", slug: "perfumes" }).name, "Perfumes");
    for (const slug of [
      "Perfumes",
      "dos palabras",
      "../perfumes",
      "perfumes\n",
      "-perfumes",
      "a--b",
    ]) {
      assert.equal(schema.safeParse({ name: "Prueba", slug }).success, false);
    }
    for (const name of ["", "  ", "a\u0000b", "a\u200bb", "x".repeat(121)]) {
      assert.equal(schema.safeParse({ name, slug: "prueba" }).success, false);
    }
    assert.equal(
      schema.safeParse({ name: "Prueba", slug: "prueba", secret: "ficticio" }).success,
      false,
    );
  }
});

test("el producto inicia en borrador y puede carecer de marca, imagen y variantes", () => {
  const data = productInputSchema.parse({ name: "Accesorio", slug: "accesorio", categoryId });
  assert.equal(data.status, "draft");
  assert.equal(data.brandId, null);
  assert.equal(data.primaryImage, null);
  assert.equal(data.isFeatured, false);
  const product = { ...fixture(), ...data, brand: null, variants: [] };
  assert.equal(adminCatalogProductSchema.safeParse(product).success, true);
  assert.equal(toPublicProduct(product), null);
});

test("los costos y precios pertenecen a la variante y la modalidad siempre es explícita", () => {
  const input = { ...fixture().variants[0] };
  delete input.id;
  delete input.productId;
  assert.equal(variantInputSchema.parse({ ...input, sku: " syn-50 " }).sku, "SYN-50");
  assert.equal(variantInputSchema.safeParse({ ...input, acquisitionCostCents: "0" }).success, true);
  // No se impone un margen comercial inventado: un precio puede ser menor que el costo.
  assert.equal(variantInputSchema.safeParse({ ...input, regularPriceCents: "100" }).success, true);
  for (const patch of [
    { acquisitionCostCents: -1 },
    { acquisitionCostCents: "-1" },
    { regularPriceCents: "0" },
    { regularPriceCents: "1.2" },
    { regularPriceCents: "1000000000000" },
    { availabilityMode: undefined },
    { availabilityMode: "automatic" },
    { sku: "a b" },
    { sku: "a/b" },
  ]) {
    assert.equal(variantInputSchema.safeParse({ ...input, ...patch }).success, false);
  }
  assert.equal(
    variantInputSchema.safeParse({ ...input, availabilityMode: "on_request" }).success,
    true,
  );
  assert.equal(
    productInputSchema.safeParse({
      name: "Prueba",
      slug: "prueba",
      categoryId,
      acquisitionCostCents: "5",
    }).success,
    false,
  );
});

test("las referencias de imagen exigen HTTPS estable sin parámetros o credenciales", () => {
  const valid = fixture().primaryImage;
  assert.equal(imageReferenceSchema.safeParse(valid).success, true);
  for (const url of [
    "http://images.example.invalid/x",
    "file:///tmp/image",
    "data:image/png;base64,AAAA",
    Object.assign(new URL("https://images.example.invalid/x"), {
      username: "user",
      // Marcador de ejemplo; no es una credencial de servicio.
      password: "placeholder",
    }).href,
    "https://images.example.invalid/x?token=synthetic",
    "https://images.example.invalid/x#fragment",
    " https://images.example.invalid/x",
    "no-url",
  ]) {
    assert.equal(imageReferenceSchema.safeParse({ ...valid, url }).success, false);
  }
  assert.equal(imageReferenceSchema.safeParse({ ...valid, alt: " " }).success, false);
});

test("la publicación exige foto y al menos una variante activa", () => {
  for (const patch of [
    { primaryImage: null },
    { variants: [] },
    { variants: [{ ...fixture().variants[0], isActive: false }] },
  ]) {
    assert.equal(adminCatalogProductSchema.safeParse({ ...fixture(), ...patch }).success, false);
  }
  assert.equal(adminCatalogProductSchema.safeParse(fixture()).success, true);
});

test("rechaza referencias ajenas, identificadores inválidos y variantes duplicadas", () => {
  for (const patch of [
    { id: "invalid" },
    { categoryId: brandId },
    { brandId: null },
    { variants: [{ ...fixture().variants[0], productId: categoryId }] },
    { variants: [fixture().variants[0], fixture().variants[0]] },
    {
      variants: [
        fixture().variants[0],
        { ...fixture().variants[0], id: categoryId, sku: "syn-50" },
      ],
    },
  ]) {
    assert.equal(adminCatalogProductSchema.safeParse({ ...fixture(), ...patch }).success, false);
  }
});

test("la proyección pública enumera campos, no serializa costos y elimina variantes inactivas", () => {
  const source = fixture();
  source.variants.push({ ...source.variants[0], id: categoryId, sku: "SYN-100", isActive: false });
  const result = toPublicProduct(source);
  assert.equal(result.currency, "BOB");
  assert.deepEqual(
    Object.keys(result).sort(),
    [
      "id",
      "name",
      "slug",
      "description",
      "currency",
      "isFeatured",
      "brand",
      "category",
      "primaryImage",
      "variants",
    ].sort(),
  );
  assert.equal(result.variants.length, 1);
  assert.deepEqual(
    Object.keys(result.variants[0]).sort(),
    ["id", "sku", "label", "regularPriceCents", "availabilityMode"].sort(),
  );
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes("4321") && !serialized.includes("acquisitionCost"));
  assert.equal(result.variants[0].regularPriceCents, "12990");
  assert.equal(result.primaryImage.url, source.primaryImage.url);
  assert.equal(Object.hasOwn(result.variants[0], "availableQuantity"), false);
  result.primaryImage.alt = "Modificado en copia pública";
  assert.equal(source.primaryImage.alt, "Frasco de prueba");
});

test("ni borradores ni desactivados se convierten en productos públicos", () => {
  for (const status of ["draft", "disabled"]) {
    assert.equal(toPublicProduct({ ...fixture(), status }), null);
  }
});

test("admite una marca ausente y múltiples variantes con códigos únicos", () => {
  const source = fixture();
  source.brandId = null;
  source.brand = null;
  source.variants.push({
    ...source.variants[0],
    id: categoryId,
    sku: "SYN-100",
    label: "100 ml",
    acquisitionCostCents: "7654",
    regularPriceCents: "19990",
    availabilityMode: "on_request",
  });
  const result = toPublicProduct(source);
  assert.equal(result.brand, null);
  assert.equal(result.variants.length, 2);
  assert.deepEqual(
    result.variants.map((v) => v.availabilityMode),
    ["stock", "on_request"],
  );
  assert.deepEqual(
    result.variants.map((v) => v.regularPriceCents),
    ["12990", "19990"],
  );
  assert.ok(!JSON.stringify(result).includes("7654"));
});
